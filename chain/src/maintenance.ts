// Fills a deployed account's blank entry points with their verifier keys, by
// maintenance updates signed by the contract's maintenance authority, and
// retires that authority with the last of them.
//
// Built by hand on the ledger-v9 API rather than through midnight-js's
// submitInsertVerifierKeyTx: compact-js before 3.0.0 (2.5.5-rc.7, the
// version stagenet's set pins, and 3.0.0-rc.3) wraps every inserted key at
// contract-operation version 'v3', which expects a `verifier-key[v6]` header,
// while a ZKIR v3 build writes `verifier-key[v7]`, whose version is 'v4'. The
// insert then fails before a transaction exists. compact-js 3.0.0 binds 'v4'
// on ledger 9. The update below is the same one compact-js builds, with the
// version the key carries, so it holds under either.
//
// Keys are packed into as few updates as fit a byte budget. The grants draft
// section 6.7 measured the per-update ceiling between 29,484 accepted and
// 32,229 refused verifier bytes, and packs to 25,000; so does this.

import { submitTx } from '@midnight-ntwrk/midnight-js-contracts';
import {
  ContractMaintenanceAuthority,
  ContractOperationVersionedVerifierKey,
  ContractState,
  Intent,
  MaintenanceUpdate,
  ReplaceAuthority,
  type SigningKey,
  type SingleUpdate,
  Transaction,
  VerifierKeyInsert,
  signData,
} from '@midnightntwrk/ledger-v9';
import { SucceedEntirely } from '@midnight-ntwrk/midnight-js-types';
import type { AccountCircuitId } from './account.ts';
import type { AccountContext } from './context.ts';
import { contractStateAt, unprovenTxOf } from './midnightJs.ts';
import { classifying } from './errors.ts';
import type { AccountProviders } from './providers.ts';

export const UPDATE_BUDGET_BYTES = 25_000;
const TTL_MS = 60 * 60 * 1000;
// ZKIR v3 keys (`verifier-key[v7]`) are contract-operation version 'v4'.
const ZKIR_V3_OPERATION_VERSION = 'v4';
// The authority registered at deploy is one key at threshold 1, signing at
// index 0.
const AUTHORITY_SIGNATURE_INDEX = 0n;

export type InsertedBatch = {
  readonly circuits: readonly AccountCircuitId[];
  readonly bytes: number;
  readonly seconds: number;
  readonly retiredAuthority: boolean;
};

const onChainState = async (providers: AccountProviders, address: string): Promise<ContractState> => {
  const state = await contractStateAt(providers.publicDataProvider, address);
  if (state === null) throw new Error(`no contract at ${address}`);
  return state;
};

// Greedy packing in roster order: each batch stays within the budget.
const pack = (keys: readonly (readonly [AccountCircuitId, Uint8Array])[]): (readonly [AccountCircuitId, Uint8Array])[][] => {
  const batches: (readonly [AccountCircuitId, Uint8Array])[][] = [];
  let current: (readonly [AccountCircuitId, Uint8Array])[] = [];
  let bytes = 0;
  for (const entry of keys) {
    if (current.length > 0 && bytes + entry[1].length > UPDATE_BUDGET_BYTES) {
      batches.push(current);
      [current, bytes] = [[], 0];
    }
    current.push(entry);
    bytes += entry[1].length;
  }
  if (current.length > 0) batches.push(current);
  return batches;
};

// One signed maintenance update, built at the authority's current counter,
// submitted and required to succeed entirely.
const submitUpdate = async (
  { network, clock }: AccountContext,
  providers: AccountProviders,
  address: string,
  signingKey: SigningKey,
  updatesAt: (counter: bigint) => SingleUpdate[],
): Promise<void> => {
  const counter = (await onChainState(providers, address)).maintenanceAuthority.counter;
  const update = new MaintenanceUpdate(address, updatesAt(counter), counter);
  const signed = update.addSignature(AUTHORITY_SIGNATURE_INDEX, signData(signingKey, update.dataToSign));
  const unprovenTx = Transaction.fromParts(network.networkId, undefined, undefined, Intent.new(new Date(clock().getTime() + TTL_MS)).addMaintenanceUpdate(signed));
  const finalized = await classifying(() => submitTx(providers, { unprovenTx: unprovenTxOf(unprovenTx) }));
  if (finalized.status !== SucceedEntirely) throw new Error(`the maintenance update did not succeed entirely: ${finalized.status}`);
};

// The grants draft section 6.7: retirement follows the last key, in the same
// update. An authority whose threshold exceeds its committee can sign
// nothing, so no one can change the contract's rules again.
const retirementAt = (counter: bigint): ReplaceAuthority => new ReplaceAuthority(new ContractMaintenanceAuthority([], 1, counter + 1n));

export type CompletionOptions = { readonly retireAuthority: boolean };

// Inserts the key of every circuit in `circuits` whose entry point is blank
// on chain, and returns what each update carried; with `retireAuthority`, the
// last update also retires the maintenance authority. Safe to run again:
// filled entry points are left alone.
export const insertMissingVerifierKeys = async (
  context: AccountContext,
  providers: AccountProviders,
  address: string,
  circuits: readonly AccountCircuitId[],
  { retireAuthority }: CompletionOptions,
): Promise<readonly InsertedBatch[]> => {
  const state = await onChainState(providers, address);
  const missing = circuits.filter((circuit) => state.operation(circuit) === undefined);
  // A retired authority signs nothing: a finished account is left as it is,
  // and one still missing keys can never be completed.
  if (state.maintenanceAuthority.committee.length === 0) {
    if (missing.length > 0) throw new Error(`the maintenance authority is retired, so ${missing.length} blank entry points can never be filled`);
    return [];
  }
  const signingKey = await providers.privateStateProvider.getSigningKey(address);
  if (signingKey === null) throw new Error(`no maintenance authority key stored for ${address}`);
  const keys = await Promise.all(missing.map(async (circuit) => [circuit, await providers.zkConfigProvider.getVerifierKey(circuit)] as const));
  const batches = pack(keys);

  const inserted: InsertedBatch[] = [];
  for (const [index, batch] of batches.entries()) {
    const startedAt = performance.now();
    const inserts: SingleUpdate[] = batch.map(
      ([circuit, key]) => new VerifierKeyInsert(circuit, new ContractOperationVersionedVerifierKey(ZKIR_V3_OPERATION_VERSION, key)),
    );
    const isLast = index === batches.length - 1;
    await submitUpdate(context, providers, address, signingKey, (counter) => (retireAuthority && isLast ? [...inserts, retirementAt(counter)] : inserts));
    inserted.push({
      circuits: batch.map(([circuit]) => circuit),
      bytes: batch.reduce((total, [, key]) => total + key.length, 0),
      seconds: (performance.now() - startedAt) / 1000,
      retiredAuthority: retireAuthority && isLast,
    });
  }
  if (retireAuthority && batches.length === 0) await submitUpdate(context, providers, address, signingKey, (counter) => [retirementAt(counter)]);
  return inserted;
};
