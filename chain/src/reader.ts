// Reading an account without a wallet: its public state from the indexer,
// and a grant's standing as its grantee sees it. Nothing here signs, pays or
// proves, so a client that only watches (an agent connector before it can pay
// fees, say) needs no wallet at all.

import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider';
import { type Bytes32, type GrantKey, type GrantScope, fromHex, grantIdFor, hexOf, readPkHash, sha256, spentCommitPreimage, x25519PublicOf } from '@kuiralabs/midnight-account';
import type { Ledger } from '../managed/Account/contract/index.js';
import { compiledContract } from './build.ts';

const { ledger } = compiledContract;
import type { Network } from './context.ts';
import { queryIndexer } from './indexer.ts';
import { contractStateAt } from './midnightJs.ts';
import { grantFromMessages } from './mailbox.ts';

export type AccountReader = {
  readonly address: string;
  readonly self: Bytes32;
  readonly readLedger: () => Promise<Ledger>;
  // The latest block's time: what the chain judges `expires_at` against.
  readonly readBlockTime: () => Promise<Date>;
  // The verifier key the account holds for a circuit, as deployed, or
  // undefined when that entry point is blank.
  readonly readVerifierKey: (circuit: string) => Promise<Uint8Array | undefined>;
};

export const accountReader = (network: Network, address: string): AccountReader => {
  const provider = indexerPublicDataProvider({ queryURL: network.indexer, subscriptionURL: network.indexerWS });
  const contractState = async () => {
    const state = await contractStateAt(provider, address);
    if (state === null) throw new Error(`no contract at ${address}`);
    return state;
  };
  return {
    address,
    self: fromHex(address, 32),
    readLedger: async (): Promise<Ledger> => ledger((await contractState()).data),
    readVerifierKey: async (circuit: string): Promise<Uint8Array | undefined> => (await contractState()).operation(circuit)?.verifierKey,
    readBlockTime: async (): Promise<Date> => {
      // The indexer reports block timestamps in milliseconds.
      const { block } = await queryIndexer<{ readonly block: { readonly timestamp: number } }>(network, '{ block { timestamp } }');
      return new Date(block.timestamp);
    },
  };
};

// Where a grant stands for its grantee, in the order the contract checks it
// (`live_grant`), then the grantee's own checks:
// - awaiting-owner: no record, so the owner has not issued it, or has since
//   revoked every grant (which clears the records);
// - revoked, stale (the account's device epoch has moved on), expired: the
//   record can never be spent again;
// - other-read-key: the record names a read key the grantee does not hold,
//   so nothing sealed to it can be opened here;
// - awaiting-response: live, but no message the record vouches for, carrying
//   the current enc_key, has arrived (a re-seal is due);
// - live: the grant can be spent, with its scope rebuilt from the message.
export type GrantStanding =
  | { readonly status: 'awaiting-owner' | 'revoked' | 'stale' | 'expired' | 'other-read-key' | 'awaiting-response' }
  | { readonly status: 'live'; readonly scope: GrantScope; readonly encSecret: Bytes32; readonly nonce: bigint; readonly spentCommit: Bytes32; readonly issuedAt: bigint };

// `fallback` holds sealed messages that arrived off chain (a response link),
// read beside the inbox and verified the same way.
export const grantStanding = (
  state: Ledger,
  grantId: Bytes32,
  readSecret: Bytes32,
  self: Bytes32,
  blockTime: Date,
  fallback: readonly Uint8Array[] = [],
): GrantStanding => {
  if (!state.grants.member(grantId)) return { status: 'awaiting-owner' };
  const record = state.grants.lookup(grantId);
  if (!record.active) return { status: 'revoked' };
  if (record.epoch !== state.device_epoch || record.gen !== state.grant_generation) return { status: 'stale' };
  if (record.scope.expires_at !== 0n && BigInt(Math.floor(blockTime.getTime() / 1000)) >= record.scope.expires_at) return { status: 'expired' };
  if (hexOf(record.scope.read_pk_hash) !== hexOf(readPkHash(x25519PublicOf(readSecret)))) return { status: 'other-read-key' };
  const inbox = Array.from({ length: Number(state.inbox_count) }, (_, index) => state.inbox.lookup(BigInt(index)));
  const grant = grantFromMessages(state, readSecret, grantId, self, [...inbox, ...fallback]);
  if (grant === undefined) return { status: 'awaiting-response' };
  return { status: 'live', scope: grant.scope, encSecret: grant.encSecret, nonce: record.nonce, spentCommit: record.spent_commit, issuedAt: record.issued_at };
};

const SLOT_COUNT = 256;

// Whether the owner can issue at a slot again: there is no record, or the
// record is a tombstone (revoked, or of an earlier device epoch). An active
// record, even an expired one, refuses a re-issue ("grant already active").
const isIssuable = (standing: GrantStanding): boolean => standing.status === 'awaiting-owner' || standing.status === 'revoked' || standing.status === 'stale';

export type SlotStanding = { readonly slot: number; readonly grantId: Bytes32; readonly standing: GrantStanding };

// A grantee's grants on an account, found without storing anything: every
// slot its key and origin can use, read until the first slot never issued.
// `grant` is the lowest live or awaiting-response one; `requestSlot` is the
// lowest slot the owner can issue at.
export const findGrant = (
  state: Ledger,
  key: GrantKey,
  clientId: string,
  readSecret: Bytes32,
  self: Bytes32,
  blockTime: Date,
  fallback: (grantId: Bytes32) => readonly Uint8Array[] = () => [],
): { readonly grant: SlotStanding | undefined; readonly requestSlot: number | undefined; readonly slots: readonly SlotStanding[] } => {
  const slots: SlotStanding[] = [];
  for (let slot = 0; slot < SLOT_COUNT; slot++) {
    const grantId = grantIdFor(self, key, clientId, slot);
    const standing = grantStanding(state, grantId, readSecret, self, blockTime, fallback(grantId));
    slots.push({ slot, grantId, standing });
    if (!state.grants.member(grantId)) break;
  }
  const grant = slots.find(({ standing }) => standing.status === 'live') ?? slots.find(({ standing }) => standing.status === 'awaiting-response');
  return { grant, requestSlot: slots.find(({ standing }) => isIssuable(standing))?.slot, slots };
};

// Whether `spent` is the running spend the record commits to.
export const opensSpentCommit = (scope: GrantScope, spentCommit: Bytes32, spent: bigint): boolean =>
  hexOf(sha256(spentCommitPreimage(scope.salt, spent))) === hexOf(spentCommit);
