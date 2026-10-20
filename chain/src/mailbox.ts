// The grant mailbox on chain (src/grants/mailbox.ts for the container): the
// owner appends a response sealed to the grantee's read key into the
// account's inbox, and the grantee finds it with its own keys, checks it
// against the grant record, and rebuilds its scope. The off-chain fallback
// carries the same sealed message and is read the same way.

import { type Bytes32, type GrantScope, type SealedResponse, openMailbox, verifyMailboxMessage } from '@kuiralabs/midnight-account';
import type { Ledger } from '../managed/Account/contract/index.js';

// The owner's sealed response to a grant, as it travels off chain (a link or
// a QR code) when the agent cannot read it from the mailbox, with the slot
// it was issued at.
export type IssuedResponse = SealedResponse & { readonly slot: number };

// Appends a sealed message to the account's inbox, one gated `append_inbox`
// (the owner session's call) per part, in order.
export const appendToMailbox = async (appendInbox: (entry: Uint8Array) => Promise<unknown>, parts: readonly Uint8Array[]): Promise<void> => {
  for (const part of parts) await appendInbox(part);
};

export type MailboxGrant = { readonly scope: GrantScope; readonly encSecret: Bytes32 };

// The account's inbox entries, in order.
export const inboxEntries = (state: Ledger): readonly Uint8Array[] =>
  Array.from({ length: Number(state.inbox_count) }, (_, index) => state.inbox.lookup(BigInt(index)));

// The newest message for `grantId` among `entries` that the record vouches for
// and that carries the account's current enc_key (verifyMailboxMessage): the
// scope, rebuilt from the message's private fields and the record's plaintext
// ones. Undefined when none qualifies.
export const grantFromMessages = (state: Ledger, readSecret: Bytes32, grantId: Bytes32, account: Bytes32, entries: readonly Uint8Array[]): MailboxGrant | undefined => {
  if (!state.grants.member(grantId)) return undefined;
  const record = state.grants.lookup(grantId).scope;
  const anchor = { objectCommit: record.object_commit, rpCommit: record.rp_commit, callerCommit: record.caller_commit, readPkHash: record.read_pk_hash, encKey: state.enc_key };
  const message = [...openMailbox(readSecret, grantId, account, entries)].reverse().find((candidate) => verifyMailboxMessage(candidate, anchor, readSecret));
  if (message === undefined) return undefined;
  const scope: GrantScope = {
    salt: message.salt,
    withdrawUnshielded: record.op_withdraw_unshielded,
    withdrawShielded: record.op_withdraw_shielded,
    withdrawShieldedToContract: record.op_withdraw_shielded_to_contract,
    read: record.read,
    object: message.object,
    perCallCap: record.per_call_cap,
    cap: record.cap,
    expiresAt: record.expires_at,
    rpIdHash: message.rpIdHash,
    readPkHash: record.read_pk_hash,
    windowLen: record.window_len,
    windowCap: record.window_cap,
    ...(message.caller === undefined ? {} : { caller: message.caller }),
  };
  return { scope, encSecret: message.encSecret };
};

// The grant from the mailbox: the account's own inbox.
export const readMailbox = (state: Ledger, readSecret: Bytes32, grantId: Bytes32, account: Bytes32): MailboxGrant | undefined =>
  grantFromMessages(state, readSecret, grantId, account, inboxEntries(state));
