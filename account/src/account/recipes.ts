// The byte recipes of a MIP-0012/MIP-0013 account, written from the text:
// device entries and boot commitments (MIP-0013 section 3; MIP-0030 section 2
// for the k1 arm), and the challenge every device-gated call is signed
// over (MIP-0013 section 5.1; schemes draft 2.2). The digest of each preimage
// is its SHA-256, so a device needs no compiled module.

import { type Bytes32, bytes32, concat, fixedWidth, pad, sha256, u8, u128, u32, u64 } from '../crypto/bytes.ts';
import type { Arm, Point } from '../crypto/curves.ts';
import { pointElement } from '../crypto/wire.ts';
import { type Envelope, assertEnvelope } from '../grants/envelope.ts';

// A raw tag used as a tuple element is padded to 32 bytes; a domain tag that
// is hashed first is padded to 64.
export const TAG_PAD = 32;
const DST_PAD = 64;

export const NO_BYTES = new Uint8Array(0);

// Grants draft section 3.4: the arm, never a wire scheme name, picks the
// marker every tag family carries.
export const ARM_MARKER: Readonly<Record<Arm, string>> = { k1: 'k1:', v1: '' };

// MIP-0013 section 5.1: SHA-256 of the tag padded to 64 bytes.
export const dst = (tag: string): Bytes32 => sha256(pad(DST_PAD, tag));

// The tag names the circuit without its arm suffix; the arm is the marker.
export const deviceAuthTag = (arm: Arm, circuit: string): string => `midnight:account:auth:${ARM_MARKER[arm]}v1:${circuit}`;
// MIP-0030 section 2: the k1 entry and boot recipes are v2, binding the
// key's envelope; the JubJub arm's stay v1.
const KEY_RECIPE_VERSION: Readonly<Record<Arm, string>> = { k1: 'v2', v1: 'v1' };
export const deviceEntryTag = (arm: Arm): string => `midnight:account:device:${ARM_MARKER[arm]}${KEY_RECIPE_VERSION[arm]}`;
export const bootTag = (arm: Arm): string => `midnight:account:boot:${ARM_MARKER[arm]}${KEY_RECIPE_VERSION[arm]}`;

// An owner device's key as the account enrols it: a k1 key with the one
// envelope it signs in (MIP-0030 section 2), a JubJub key alone.
export type DeviceKey = { readonly arm: 'k1'; readonly pk: Point; readonly envelope: Envelope } | { readonly arm: 'v1'; readonly pk: Point };

// MIP-0012 section 6.4: an InboxEntry is a fixed 192-byte container.
export const INBOX_ENTRY_BYTES = 192;

// The `QualifiedShieldedCoinInfo` a shielded circuit's `held_coin` witness
// returns.
export type HeldCoin = { readonly nonce: Bytes32; readonly color: Bytes32; readonly value: bigint; readonly mtIndex: bigint };

export const coinElements = (coin: HeldCoin): Uint8Array =>
  concat(bytes32(coin.nonce, 'coin.nonce'), bytes32(coin.color, 'coin.color'), u128(coin.value), u64(coin.mtIndex));

// MIP-0012 sections 5 and 6.3: the three ways assets leave an account, which
// device calls and grant calls share.
export const WITHDRAW_OPERATIONS = ['withdraw_unshielded', 'withdraw_shielded', 'withdraw_shielded_to_contract'] as const;
export type WithdrawOperation = (typeof WITHDRAW_OPERATIONS)[number];
export type ShieldedWithdrawOperation = Exclude<WithdrawOperation, 'withdraw_unshielded'>;

// Their leading arguments in declaration order: [color, amount, recipient]
// unshielded, [recipient, color, amount] shielded.
export const unshieldedWithdrawElements = (color: Bytes32, amount: bigint, recipient: Bytes32): Uint8Array =>
  concat(bytes32(color, 'color'), u128(amount), bytes32(recipient, 'recipient'));

export const shieldedWithdrawHead = (recipient: Bytes32, color: Bytes32, amount: bigint): Uint8Array =>
  concat(bytes32(recipient, 'recipient'), bytes32(color, 'color'), u128(amount));

export type AccountCall =
  | { readonly circuit: 'withdraw_unshielded'; readonly color: Bytes32; readonly amount: bigint; readonly recipient: Bytes32 }
  | {
      readonly circuit: ShieldedWithdrawOperation;
      readonly recipient: Bytes32;
      readonly color: Bytes32;
      readonly amount: bigint;
      readonly coin: HeldCoin;
    }
  | { readonly circuit: 'add_device'; readonly newPk: Point }
  | { readonly circuit: 'remove_device'; readonly entry: Bytes32 }
  | { readonly circuit: 'rotate_enc_key'; readonly newKey: Bytes32 }
  | { readonly circuit: 'append_inbox'; readonly entry: Uint8Array }
  | { readonly circuit: 'append_inbox_batch'; readonly entries: readonly Uint8Array[] };

// The most entries one `append_inbox_batch` appends: its arguments are a
// vector of this many entries and the count of those in use, the rest zero.
export const INBOX_BATCH_SIZE = 4;

// The account's device-gated circuits (MIP-0012 sections 5 to 6.7, MIP-0013
// section 6).
export const ACCOUNT_GATED_CIRCUITS = [
  'withdraw_unshielded',
  'withdraw_shielded',
  'withdraw_shielded_to_contract',
  'add_device',
  'remove_device',
  'rotate_enc_key',
  'append_inbox',
  'append_inbox_batch',
] as const satisfies readonly AccountCall['circuit'][];

// A batch's arguments: INBOX_BATCH_SIZE entries, those not in use all zero,
// then how many are in use (1 to INBOX_BATCH_SIZE).
export const inboxBatchElements = (entries: readonly Uint8Array[]): Uint8Array => {
  if (entries.length < 1 || entries.length > INBOX_BATCH_SIZE) throw new Error(`a batch appends 1 to ${INBOX_BATCH_SIZE} entries, not ${entries.length}`);
  const slots = Array.from({ length: INBOX_BATCH_SIZE }, (_, index) => (index < entries.length ? fixedWidth(INBOX_ENTRY_BYTES, entries[index] ?? new Uint8Array(), 'entry') : new Uint8Array(INBOX_ENTRY_BYTES)));
  return concat(...slots, u8(entries.length));
};

// An account call's arguments, then the values its witnesses return.
export const accountCallElements = (call: AccountCall): Uint8Array => {
  switch (call.circuit) {
    case 'withdraw_unshielded':
      return unshieldedWithdrawElements(call.color, call.amount, call.recipient);
    case 'withdraw_shielded':
    case 'withdraw_shielded_to_contract':
      return concat(shieldedWithdrawHead(call.recipient, call.color, call.amount), coinElements(call.coin));
    case 'add_device':
      return pointElement(call.newPk);
    case 'remove_device':
      return bytes32(call.entry, 'entry');
    case 'rotate_enc_key':
      return bytes32(call.newKey, 'new_key');
    case 'append_inbox':
      return fixedWidth(INBOX_ENTRY_BYTES, call.entry, 'entry');
    case 'append_inbox_batch':
      return inboxBatchElements(call.entries);
  }
};

// Who signs a challenge. The JubJub arm's challenge also binds the
// signature's announcement `sig_r` and the grinding counter (MIP-0013 5.1).
export type Signer =
  | { readonly arm: 'k1'; readonly pk: Point }
  | { readonly arm: 'v1'; readonly pk: Point; readonly sigR: Point; readonly grindNonce: bigint };

// What the signer's arm adds around a challenge (schemes draft 2.2): after
// `self`, the two coordinates on the ECDSA arms and `sig_r` then `pk` on the
// JubJub arm; at the end, nothing on the ECDSA arms and `grind_nonce` on
// JubJub.
export const challengeFraming = (signer: Signer): { readonly key: Uint8Array; readonly tail: Uint8Array } =>
  signer.arm === 'k1'
    ? { key: pointElement(signer.pk), tail: NO_BYTES }
    : { key: concat(pointElement(signer.sigR), pointElement(signer.pk)), tail: u64(signer.grindNonce) };

// MIP-0013 section 5.1: [DST, self, <key>, ...args, ...witness values,
// auth_nonce, <tail>] for any device-gated circuit, given its encoded
// arguments and witness values.
export const deviceChallengePreimageOf = (self: Bytes32, signer: Signer, circuit: string, elements: Uint8Array, authNonce: bigint): Uint8Array => {
  const { key, tail } = challengeFraming(signer);
  return concat(dst(deviceAuthTag(signer.arm, circuit)), bytes32(self, 'self'), key, elements, u64(authNonce), tail);
};

export const accountChallengePreimage = (self: Bytes32, signer: Signer, call: AccountCall, authNonce: bigint): Uint8Array =>
  deviceChallengePreimageOf(self, signer, call.circuit, accountCallElements(call), authNonce);

// The single-use device entry of a key at a use counter, and the boot
// commitment; keys bind as their two coordinates on every arm, and a k1 key
// its envelope after them.
const keyElements = (key: DeviceKey): Uint8Array =>
  key.arm === 'k1' ? concat(pointElement(key.pk), u8(assertEnvelope(key.envelope))) : pointElement(key.pk);

export const deviceEntryPreimage = (self: Bytes32, key: DeviceKey, epoch: bigint, useCounter: bigint): Uint8Array =>
  concat(pad(TAG_PAD, deviceEntryTag(key.arm)), bytes32(self, 'self'), keyElements(key), u32(epoch), u64(useCounter));

export const bootCommitmentPreimage = (key: DeviceKey, salt: Bytes32): Uint8Array =>
  concat(pad(TAG_PAD, bootTag(key.arm)), bytes32(salt, 'salt'), keyElements(key));
