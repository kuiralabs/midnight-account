// The byte recipes of the scoped-grants draft MIP (sections 3.1, 4.3 to 4.5,
// 6.1 and 6.3), of MIP-0013 sections 3 and 5.1, and of the schemes draft
// section 2.2, written from their text alone. Each `…Preimage` returns the
// exact bytes the text lists; the digest is SHA-256 of them, so a dApp, a
// device or a grantee needs no compiled module.

import { ascii, concat, flag, littleEndianBytes, pad, sha256, u128, u64, u8 } from './bytes.ts';
import { assertNormalisedClientId } from './clientId.ts';
import type { Arm, Point } from './curves.ts';
import { pointElement } from './wire.ts';

export type Bytes32 = Uint8Array;

// The k1 digest selector of section 3.1: 0 signs H(h), 1 signs the dApp
// connector's prefixed form. Only k1 carries one.
export const ENVELOPES = [0, 1] as const;
export type Envelope = (typeof ENVELOPES)[number];

export type K1GrantKey = { readonly arm: 'k1'; readonly pk: Point; readonly envelope: Envelope };
export type GrantKey = K1GrantKey | { readonly arm: 'v1'; readonly pk: Point };

// Section 4.5: 0 = any recipient, 1 = user address, 2 = zswap coin public key,
// 3 = contract address.
export const RECIPIENT_KINDS = [0, 1, 2, 3] as const;
export type RecipientKind = (typeof RECIPIENT_KINDS)[number];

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
};

// The `QualifiedShieldedCoinInfo` a shielded twin's `held_coin` witness returns.
export type HeldCoin = { readonly nonce: Bytes32; readonly color: Bytes32; readonly value: bigint; readonly mtIndex: bigint };

export const GRANT_OPERATIONS = ['withdraw_unshielded', 'withdraw_shielded', 'withdraw_shielded_to_contract'] as const;
export type GrantOperation = (typeof GRANT_OPERATIONS)[number];

export type GrantCall =
  | { readonly operation: 'withdraw_unshielded'; readonly color: Bytes32; readonly amount: bigint; readonly recipient: Bytes32 }
  | {
      readonly operation: Exclude<GrantOperation, 'withdraw_unshielded'>;
      readonly recipient: Bytes32;
      readonly color: Bytes32;
      readonly amount: bigint;
      readonly changeEntry: Uint8Array;
      readonly encPk: Bytes32;
      readonly coin: HeldCoin;
    };

export const LIFECYCLE_CIRCUITS = ['issue_grant', 'revoke_grant', 'revoke_all_grants'] as const;
export type LifecycleCircuit = (typeof LIFECYCLE_CIRCUITS)[number];

export type LifecycleCall =
  | { readonly circuit: 'issue_grant'; readonly grantId: Bytes32; readonly scopeDigest: Bytes32 }
  | { readonly circuit: 'revoke_grant'; readonly grantId: Bytes32 }
  | { readonly circuit: 'revoke_all_grants' };

// The account's own device-gated circuits (MIP-0012 sections 5 to 6.7,
// MIP-0013 section 6), each call with its arguments in declaration order and,
// for the shielded ones, the coin their `held_coin` witness returns.
export const ACCOUNT_CIRCUITS = [
  'withdraw_unshielded',
  'withdraw_shielded',
  'withdraw_shielded_to_contract',
  'add_device',
  'remove_device',
  'rotate_enc_key',
  'append_inbox',
] as const;
export type AccountCircuit = (typeof ACCOUNT_CIRCUITS)[number];

export const INBOX_ENTRY_BYTES = 192;

export type AccountCall =
  | { readonly circuit: 'withdraw_unshielded'; readonly color: Bytes32; readonly amount: bigint; readonly recipient: Bytes32 }
  | {
      readonly circuit: 'withdraw_shielded' | 'withdraw_shielded_to_contract';
      readonly recipient: Bytes32;
      readonly color: Bytes32;
      readonly amount: bigint;
      readonly coin: HeldCoin;
    }
  | { readonly circuit: 'add_device'; readonly newPk: Point }
  | { readonly circuit: 'remove_device'; readonly entry: Bytes32 }
  | { readonly circuit: 'rotate_enc_key'; readonly newKey: Bytes32 }
  | { readonly circuit: 'append_inbox'; readonly entry: Uint8Array };

// Every call a device signs: the account's circuits and the grant lifecycle.
export type DeviceCall = AccountCall | LifecycleCall;
export type DeviceCircuit = DeviceCall['circuit'];

// Who signs a challenge. The JubJub arm's challenge also binds the
// signature's announcement `sig_r` and the grinding counter (MIP-0013 5.1).
export type Signer =
  | { readonly arm: 'k1'; readonly pk: Point }
  | { readonly arm: 'v1'; readonly pk: Point; readonly sigR: Point; readonly grindNonce: bigint };

export const ENVELOPE_1_PREFIX = 'midnight_signed_message:32:';
// A shielded twin's change entry is an InboxEntry (MIP-0012 section 6.4).
export const CHANGE_ENTRY_BYTES = INBOX_ENTRY_BYTES;

const ENVELOPE_1_PREFIX_BYTES = ascii(ENVELOPE_1_PREFIX);
const NO_BYTES = new Uint8Array(0);

const IDENTITY_PAD = 32;
const DST_PAD = 64;

// Section 3.4: the arm, never the wire scheme name, picks the marker.
const MARKER: Readonly<Record<Arm, string>> = { k1: 'k1:', v1: '' };

export const grantIdTag = (arm: Arm): string => `midnight:account:grant:id:${MARKER[arm]}v1`;
export const grantAuthTag = (arm: Arm, operation: GrantOperation): string => `midnight:account:grant:auth:${MARKER[arm]}v1:${operation}`;
// MIP-0013 section 5.1: the tag names the circuit without its arm suffix; the
// arm is the family's marker.
export const deviceAuthTag = (arm: Arm, circuit: DeviceCircuit): string => `midnight:account:auth:${MARKER[arm]}v1:${circuit}`;
export const deviceEntryTag = (arm: Arm): string => `midnight:account:device:${MARKER[arm]}v1`;
export const bootTag = (arm: Arm): string => `midnight:account:boot:${MARKER[arm]}v1`;

const ORIGIN_TAG = 'midnight:account:grant:origin:v1';
const OBJECT_TAG = 'midnight:account:grant:obj:v1';
const SPENT_TAG = 'midnight:account:grant:spent:v1';
const RP_TAG = 'midnight:account:grant:rp:v1';
const SCOPE_TAG = 'midnight:account:grant:scope:v1';

// A per-circuit domain-separation tag: SHA-256 of the tag padded to 64 bytes.
export const dst = (tag: string): Bytes32 => sha256(pad(DST_PAD, tag));

const fixed = (width: number, bytes: Uint8Array, name: string): Uint8Array => {
  if (bytes.length !== width) throw new Error(`${name} must be ${width} bytes, got ${bytes.length}`);
  return bytes;
};

const bytes32 = (bytes: Uint8Array, name: string): Bytes32 => fixed(32, bytes, name);

// Section 3.1.
export const envelopeMessage = (envelope: Envelope, h: Bytes32): Uint8Array =>
  envelope === 0 ? bytes32(h, 'h') : concat(ENVELOPE_1_PREFIX_BYTES, bytes32(h, 'h'));

export const envelopeDigest = (envelope: Envelope, h: Bytes32): Bytes32 => sha256(envelopeMessage(envelope, h));

// Section 4.4. The caller hands in a `client_id` already normalised; one that
// is not is refused rather than normalised here (see clientId.ts). Unlike the
// key guard, this refusal sits inside the recipe: the text defines
// `origin_hash` only over a normalised `client_id`, whereas it defines
// `grant_id` over any key, the JubJub identity included.
export const originHashPreimage = (clientId: string): Uint8Array =>
  concat(pad(IDENTITY_PAD, ORIGIN_TAG), ascii(assertNormalisedClientId(clientId)));

export const originHash = (clientId: string): Bytes32 => sha256(originHashPreimage(clientId));

// Section 4.3.
export const grantIdPreimage = (self: Bytes32, key: GrantKey, originHash: Bytes32, slot: number): Uint8Array =>
  concat(
    pad(IDENTITY_PAD, grantIdTag(key.arm)),
    bytes32(self, 'self'),
    pointElement(key.pk),
    ...(key.arm === 'k1' ? [u8(key.envelope)] : []),
    bytes32(originHash, 'origin_hash'),
    u8(slot),
  );

// Section 4.5.
export const objectCommitPreimage = (salt: Bytes32, object: GrantObject): Uint8Array =>
  concat(pad(IDENTITY_PAD, OBJECT_TAG), bytes32(salt, 'scope_salt'), objectFields(object));

const objectFields = (object: GrantObject): Uint8Array =>
  concat(bytes32(object.color, 'color'), u8(object.recipientKind), bytes32(object.recipient, 'recipient'), u128(object.maxCoinValue));

export const spentCommitPreimage = (salt: Bytes32, spent: bigint): Uint8Array =>
  concat(pad(IDENTITY_PAD, SPENT_TAG), bytes32(salt, 'scope_salt'), u128(spent));

export const rpCommitPreimage = (salt: Bytes32, rpIdHash: Bytes32): Uint8Array =>
  concat(pad(IDENTITY_PAD, RP_TAG), bytes32(salt, 'scope_salt'), bytes32(rpIdHash, 'rp_id_hash'));

export const scopeDigestPreimage = (scope: GrantScope): Uint8Array =>
  concat(
    pad(IDENTITY_PAD, SCOPE_TAG),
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
  );

// What the signer's arm adds around a challenge (schemes draft 2.2): after
// `self`, the two coordinates on the ECDSA arms and `sig_r` then `pk` on the
// JubJub arm; at the end, nothing on the ECDSA arms and `grind_nonce` on
// JubJub.
const framing = (signer: Signer): { readonly key: Uint8Array; readonly tail: Uint8Array } =>
  signer.arm === 'k1'
    ? { key: pointElement(signer.pk), tail: NO_BYTES }
    : { key: concat(pointElement(signer.sigR), pointElement(signer.pk)), tail: u64(signer.grindNonce) };

// Section 6.3: the operation's arguments in declaration order, then the
// values its witnesses return.
const callElements = (call: GrantCall): Uint8Array => {
  if (call.operation === 'withdraw_unshielded') {
    return concat(bytes32(call.color, 'color'), u128(call.amount), bytes32(call.recipient, 'recipient'));
  }
  return concat(
    bytes32(call.recipient, 'recipient'),
    bytes32(call.color, 'color'),
    u128(call.amount),
    fixed(CHANGE_ENTRY_BYTES, call.changeEntry, 'change_entry'),
    bytes32(call.encPk, 'enc_pk'),
    coinElements(call.coin),
  );
};

export type GrantRecord = { readonly grantId: Bytes32; readonly issuedAt: bigint; readonly nonce: bigint };

export const grantChallengePreimage = (self: Bytes32, signer: Signer, grant: GrantRecord, call: GrantCall): Uint8Array => {
  const { key, tail } = framing(signer);
  return concat(
    dst(grantAuthTag(signer.arm, call.operation)),
    bytes32(self, 'self'),
    key,
    bytes32(grant.grantId, 'grant_id'),
    u64(grant.issuedAt),
    callElements(call),
    u64(grant.nonce),
    tail,
  );
};

const coinElements = (coin: HeldCoin): Uint8Array =>
  concat(bytes32(coin.nonce, 'coin.nonce'), bytes32(coin.color, 'coin.color'), u128(coin.value), u64(coin.mtIndex));

// MIP-0013 section 5.1 and the grants draft section 6.1: a device call's
// arguments, then the values its witnesses return.
const deviceCallElements = (call: DeviceCall): Uint8Array => {
  switch (call.circuit) {
    case 'withdraw_unshielded':
      return concat(bytes32(call.color, 'color'), u128(call.amount), bytes32(call.recipient, 'recipient'));
    case 'withdraw_shielded':
    case 'withdraw_shielded_to_contract':
      return concat(bytes32(call.recipient, 'recipient'), bytes32(call.color, 'color'), u128(call.amount), coinElements(call.coin));
    case 'add_device':
      return pointElement(call.newPk);
    case 'remove_device':
      return bytes32(call.entry, 'entry');
    case 'rotate_enc_key':
      return bytes32(call.newKey, 'new_key');
    case 'append_inbox':
      return fixed(INBOX_ENTRY_BYTES, call.entry, 'entry');
    case 'issue_grant':
      return concat(bytes32(call.grantId, 'grant_id'), bytes32(call.scopeDigest, 'scope_digest'));
    case 'revoke_grant':
      return bytes32(call.grantId, 'grant_id');
    case 'revoke_all_grants':
      return NO_BYTES;
  }
};

export const deviceChallengePreimage = (self: Bytes32, signer: Signer, call: DeviceCall, authNonce: bigint): Uint8Array => {
  const { key, tail } = framing(signer);
  return concat(dst(deviceAuthTag(signer.arm, call.circuit)), bytes32(self, 'self'), key, deviceCallElements(call), u64(authNonce), tail);
};

// MIP-0013 section 3, and the schemes draft 3.1 for the ECDSA arms: the
// single-use device entry of a key at a use counter, and the boot commitment.
export const deviceEntryPreimage = (self: Bytes32, arm: Arm, pk: Point, epoch: bigint, useCounter: bigint): Uint8Array =>
  concat(pad(IDENTITY_PAD, deviceEntryTag(arm)), bytes32(self, 'self'), pointElement(pk), littleEndianBytes(epoch, 4), u64(useCounter));

export const bootCommitmentPreimage = (arm: Arm, salt: Bytes32, pk: Point): Uint8Array =>
  concat(pad(IDENTITY_PAD, bootTag(arm)), bytes32(salt, 'salt'), pointElement(pk));
