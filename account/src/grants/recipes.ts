// The byte recipes of the scoped-grants draft (sections 4.3 to 4.5, 6.1 and
// 6.3), written from its text alone: the grant identity, the origin hash, the
// scope commitments and digest, and the grant and lifecycle challenges. They
// extend the account's device recipes (src/account) as the draft extends the
// MIP-0013 seam.

import {
  type AccountCall,
  type HeldCoin,
  INBOX_ENTRY_BYTES,
  type ShieldedWithdrawOperation,
  type Signer,
  TAG_PAD,
  WITHDRAW_OPERATIONS,
  ARM_MARKER,
  NO_BYTES,
  accountCallElements,
  challengeFraming,
  coinElements,
  deviceChallengePreimageOf,
  dst,
  shieldedWithdrawHead,
  unshieldedWithdrawElements,
} from '../account/recipes.ts';
import { type Bytes32, ascii, bytes32, concat, fixedWidth, flag, pad, sha256, u128, u64, u8 } from '../crypto/bytes.ts';
import type { Arm, Point } from '../crypto/curves.ts';
import { pointElement } from '../crypto/wire.ts';
import { assertNormalisedClientId } from './clientId.ts';
import { type Envelope, assertEnvelope } from './envelope.ts';

export type K1GrantKey = { readonly arm: 'k1'; readonly pk: Point; readonly envelope: Envelope };
export type GrantKey = K1GrantKey | { readonly arm: 'v1'; readonly pk: Point };

// Section 4.2: 0 = any recipient, 1 = user address, 2 = zswap coin public key,
// 3 = contract address.
export const RECIPIENT_KINDS = [0, 1, 2, 3] as const;
export type RecipientKind = (typeof RECIPIENT_KINDS)[number];

export const assertRecipientKind = (kind: number): RecipientKind => {
  const known = RECIPIENT_KINDS.find((candidate) => candidate === kind);
  if (known === undefined) throw new Error(`recipient kind ${kind} is not defined`);
  return known;
};

export type GrantObject = {
  readonly color: Bytes32;
  readonly recipientKind: RecipientKind;
  readonly recipient: Bytes32;
  readonly maxCoinValue: bigint;
};

export type GrantScope = {
  readonly salt: Bytes32;
  readonly withdrawUnshielded: boolean;
  readonly withdrawShielded: boolean;
  readonly withdrawShieldedToContract: boolean;
  readonly read: boolean;
  readonly object: GrantObject;
  readonly perCallCap: bigint;
  readonly cap: bigint;
  readonly expiresAt: bigint;
  readonly rpIdHash: Bytes32;
  readonly readPkHash: Bytes32;
  readonly windowLen: bigint;
  readonly windowCap: bigint;
  // Section 4.5, the caller revision: the one contract that must call the
  // account to spend under the grant, or absent for any caller. The record
  // keeps only its salted commitment (callerCommitOf).
  readonly caller?: Bytes32;
};

// Section 6.1: a grant admits exactly the account's three withdrawals.
export const GRANT_OPERATIONS = WITHDRAW_OPERATIONS;
export type GrantOperation = (typeof GRANT_OPERATIONS)[number];

// A shielded twin's change entry is an InboxEntry (MIP-0012 section 6.4).
export const CHANGE_ENTRY_BYTES = INBOX_ENTRY_BYTES;

export type GrantCall =
  | { readonly operation: 'withdraw_unshielded'; readonly color: Bytes32; readonly amount: bigint; readonly recipient: Bytes32 }
  | {
      readonly operation: ShieldedWithdrawOperation;
      readonly recipient: Bytes32;
      readonly color: Bytes32;
      readonly amount: bigint;
      readonly changeEntry: Uint8Array;
      readonly encPk: Bytes32;
      readonly coin: HeldCoin;
    };

// The record fields a grant challenge binds (section 6.3).
export type GrantRecord = { readonly grantId: Bytes32; readonly issuedAt: bigint; readonly nonce: bigint };

export const LIFECYCLE_CIRCUITS = ['issue_grant', 'revoke_grant', 'revoke_all_grants'] as const;
export type LifecycleCircuit = (typeof LIFECYCLE_CIRCUITS)[number];

export type LifecycleCall =
  | { readonly circuit: 'issue_grant'; readonly grantId: Bytes32; readonly scopeDigest: Bytes32 }
  | { readonly circuit: 'revoke_grant'; readonly grantId: Bytes32 }
  | { readonly circuit: 'revoke_all_grants' };

// Every call a device signs on a grant-capable account.
export type DeviceCall = AccountCall | LifecycleCall;
export type DeviceCircuit = DeviceCall['circuit'];

export const grantIdTag = (arm: Arm): string => `midnight:account:grant:id:${ARM_MARKER[arm]}v1`;
export const grantAuthTag = (arm: Arm, operation: GrantOperation): string => `midnight:account:grant:auth:${ARM_MARKER[arm]}v1:${operation}`;

const ORIGIN_TAG = 'midnight:account:grant:origin:v1';
const OBJECT_TAG = 'midnight:account:grant:obj:v1';
const SPENT_TAG = 'midnight:account:grant:spent:v1';
const RP_TAG = 'midnight:account:grant:rp:v1';
const SCOPE_TAG = 'midnight:account:grant:scope:v2';
const CALLER_TAG = 'midnight:account:grant:caller:v1';

// Section 4.4. The caller hands in a `client_id` already normalised; one that
// is not is refused rather than normalised here (see clientId.ts). Unlike the
// key guard, this refusal sits inside the recipe: the text defines
// `origin_hash` only over a normalised `client_id`, whereas it defines
// `grant_id` over any key, the JubJub identity included.
export const originHashPreimage = (clientId: string): Uint8Array =>
  concat(pad(TAG_PAD, ORIGIN_TAG), ascii(assertNormalisedClientId(clientId)));

export const originHash = (clientId: string): Bytes32 => sha256(originHashPreimage(clientId));

// Section 4.3.
export const grantIdPreimage = (self: Bytes32, key: GrantKey, originHash: Bytes32, slot: number): Uint8Array =>
  concat(
    pad(TAG_PAD, grantIdTag(key.arm)),
    bytes32(self, 'self'),
    pointElement(key.pk),
    ...(key.arm === 'k1' ? [u8(assertEnvelope(key.envelope))] : []),
    bytes32(originHash, 'origin_hash'),
    u8(slot),
  );

// Section 4.5.
const objectFields = (object: GrantObject): Uint8Array =>
  concat(
    bytes32(object.color, 'color'),
    u8(assertRecipientKind(object.recipientKind)),
    bytes32(object.recipient, 'recipient'),
    u128(object.maxCoinValue),
  );

export const objectCommitPreimage = (salt: Bytes32, object: GrantObject): Uint8Array =>
  concat(pad(TAG_PAD, OBJECT_TAG), bytes32(salt, 'scope_salt'), objectFields(object));

export const spentCommitPreimage = (salt: Bytes32, spent: bigint): Uint8Array =>
  concat(pad(TAG_PAD, SPENT_TAG), bytes32(salt, 'scope_salt'), u128(spent));

export const rpCommitPreimage = (salt: Bytes32, rpIdHash: Bytes32): Uint8Array =>
  concat(pad(TAG_PAD, RP_TAG), bytes32(salt, 'scope_salt'), bytes32(rpIdHash, 'rp_id_hash'));

// Section 4.5, the caller revision: a pinned caller's commitment. An unpinned
// grant's `caller_commit` is the all-zero sentinel, not a hash.
export const callerCommitPreimage = (salt: Bytes32, caller: Bytes32): Uint8Array =>
  concat(pad(TAG_PAD, CALLER_TAG), bytes32(salt, 'scope_salt'), bytes32(caller, 'caller'));

export const NO_CALLER: Bytes32 = new Uint8Array(32);

// The `caller_commit` of a scope: the commitment to `caller`, or zero for none.
// A pin whose commitment would be the zero sentinel is refused (section 4.5).
export const callerCommitOf = (salt: Bytes32, caller: Bytes32 | undefined): Bytes32 => {
  if (caller === undefined) return NO_CALLER;
  const commit = sha256(callerCommitPreimage(salt, caller));
  if (commit.every((byte) => byte === 0)) throw new Error('invalid_request: a caller pin may not commit to the zero sentinel');
  return commit;
};

// A caller as a 32-byte field of a sealed message: its address, or the zero
// address for none, as the contract encodes an absent caller.
export const callerField = (caller: Bytes32 | undefined): Bytes32 => (caller === undefined ? NO_CALLER : bytes32(caller, 'caller'));
export const callerFromField = (field: Bytes32): Bytes32 | undefined => (field.every((byte) => byte === 0) ? undefined : field);

// Section 4.5: eighteen elements, `caller_commit` last (scope:v2).
export const scopeDigestPreimage = (scope: GrantScope): Uint8Array =>
  concat(
    pad(TAG_PAD, SCOPE_TAG),
    bytes32(scope.salt, 'scope_salt'),
    flag(scope.withdrawUnshielded),
    flag(scope.withdrawShielded),
    flag(scope.withdrawShieldedToContract),
    flag(scope.read),
    objectFields(scope.object),
    u128(scope.perCallCap),
    u128(scope.cap),
    u64(scope.expiresAt),
    bytes32(scope.rpIdHash, 'rp_id_hash'),
    bytes32(scope.readPkHash, 'read_pk_hash'),
    u64(scope.windowLen),
    u128(scope.windowCap),
    bytes32(callerCommitOf(scope.salt, scope.caller), 'caller_commit'),
  );

// Section 6.3: the operation's arguments in declaration order, then the
// values its witnesses return.
const grantCallElements = (call: GrantCall): Uint8Array =>
  call.operation === 'withdraw_unshielded'
    ? unshieldedWithdrawElements(call.color, call.amount, call.recipient)
    : concat(
        shieldedWithdrawHead(call.recipient, call.color, call.amount),
        fixedWidth(CHANGE_ENTRY_BYTES, call.changeEntry, 'change_entry'),
        bytes32(call.encPk, 'enc_pk'),
        coinElements(call.coin),
      );

export const grantChallengePreimage = (self: Bytes32, signer: Signer, grant: GrantRecord, call: GrantCall): Uint8Array => {
  const { key, tail } = challengeFraming(signer);
  return concat(
    dst(grantAuthTag(signer.arm, call.operation)),
    bytes32(self, 'self'),
    key,
    bytes32(grant.grantId, 'grant_id'),
    u64(grant.issuedAt),
    grantCallElements(call),
    u64(grant.nonce),
    tail,
  );
};

// Section 6.1: the lifecycle circuits sign in the device families, and
// `issue_grant` covers [grant_id, scope_digest].
const lifecycleElements = (call: LifecycleCall): Uint8Array => {
  switch (call.circuit) {
    case 'issue_grant':
      return concat(bytes32(call.grantId, 'grant_id'), bytes32(call.scopeDigest, 'scope_digest'));
    case 'revoke_grant':
      return bytes32(call.grantId, 'grant_id');
    case 'revoke_all_grants':
      return NO_BYTES;
  }
};

const isLifecycleCall = (call: DeviceCall): call is LifecycleCall => LIFECYCLE_CIRCUITS.some((circuit) => circuit === call.circuit);

export const deviceChallengePreimage = (self: Bytes32, signer: Signer, call: DeviceCall, authNonce: bigint): Uint8Array =>
  deviceChallengePreimageOf(self, signer, call.circuit, isLifecycleCall(call) ? lifecycleElements(call) : accountCallElements(call), authNonce);
