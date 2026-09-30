// Fills a deployed account's blank entry points with their verifier keys,
// by maintenance updates signed by the contract's maintenance authority.
//
// Built by hand on the ledger-v9 API rather than through midnight-js's
// submitInsertVerifierKeyTx: compact-js 3.0.0-rc.3 (the version midnight-js
// 5.0.0-rc.1 pins, and every 3.0.0 release so far) wraps every inserted key
// at contract-operation version 'v3', which expects a `verifier-key[v6]`
// header, while a ZKIR v3 build writes `verifier-key[v7]`, whose version is
// 'v4'. The insert then fails before a transaction exists. The update below
// is the same one compact-js builds, with the version the key carries.
//
// Keys are packed into as few updates as fit a byte budget. The grants draft
// section 6.7 measured the per-update ceiling between 29,484 accepted and
// 32,229 refused verifier bytes, and packs to 25,000; so does this.

import { submitTx } from '@midnight-ntwrk/midnight-js-contracts';
import { getNetworkId } from '@midnight-ntwrk/midnight-js-network-id';
import {
  ContractOperationVersionedVerifierKey,
  ContractState,
  Intent,
  MaintenanceUpdate,
  Transaction,
  VerifierKeyInsert,
  signData,
} from '@midnight-ntwrk/midnight-js-protocol/ledger';
import { SucceedEntirely } from '@midnight-ntwrk/midnight-js-types';
import type { MidnightProviders } from '@midnight-ntwrk/midnight-js-types';
import type { AccountCircuitId, AccountPrivateState } from './account.ts';

export const UPDATE_BUDGET_BYTES = 25_000;
const TTL_MS = 60 * 60 * 1000;
// ZKIR v3 keys (`verifier-key[v7]`) are contract-operation version 'v4'.
const ZKIR_V3_OPERATION_VERSION = 'v4';
// The authority registered at deploy is one key at threshold 1, signing at
// index 0.
const AUTHORITY_SIGNATURE_INDEX = 0n;

type AccountProviders = MidnightProviders<AccountCircuitId, string, AccountPrivateState>;

export type InsertedBatch = { readonly circuits: readonly AccountCircuitId[]; readonly bytes: number; readonly seconds: number };

const onChainState = async (providers: AccountProviders, address: string): Promise<ContractState> => {
  const state = await providers.publicDataProvider.queryContractState(address);
  if (state === null) throw new Error(`no contract at ${address}`);
  return ContractState.deserialize(state.serialize());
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

// Inserts the key of every circuit in `circuits` whose entry point is blank
// on chain, and returns what each update carried. Safe to run again: filled
// entry points are left alone.
export const insertMissingVerifierKeys = async (
  providers: AccountProviders,
  address: string,
  circuits: readonly AccountCircuitId[],
): Promise<readonly InsertedBatch[]> => {
  const signingKey = await providers.privateStateProvider.getSigningKey(address);
  if (signingKey === null) throw new Error(`no maintenance authority key stored for ${address}`);
  const state = await onChainState(providers, address);
  const missing = circuits.filter((circuit) => state.operation(circuit) === undefined);
  const keys = await Promise.all(missing.map(async (circuit) => [circuit, await providers.zkConfigProvider.getVerifierKey(circuit)] as const));

  const inserted: InsertedBatch[] = [];
  for (const batch of pack(keys)) {
    const startedAt = Date.now();
    const counter = (await onChainState(providers, address)).maintenanceAuthority.counter;
    const update = new MaintenanceUpdate(
      address,
      batch.map(([circuit, key]) => new VerifierKeyInsert(circuit, new ContractOperationVersionedVerifierKey(ZKIR_V3_OPERATION_VERSION, key))),
      counter,
    );
    const signed = update.addSignature(AUTHORITY_SIGNATURE_INDEX, signData(signingKey, update.dataToSign));
    const unprovenTx = Transaction.fromParts(getNetworkId(), undefined, undefined, Intent.new(new Date(Date.now() + TTL_MS)).addMaintenanceUpdate(signed));
    const finalized = await submitTx(providers, { unprovenTx });
    if (finalized.status !== SucceedEntirely) throw new Error(`the maintenance update did not succeed entirely: ${finalized.status}`);
    inserted.push({
      circuits: batch.map(([circuit]) => circuit),
      bytes: batch.reduce((total, [, key]) => total + key.length, 0),
      seconds: (Date.now() - startedAt) / 1000,
    });
  }
  return inserted;
};
