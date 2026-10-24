// The owner-device mailbox: what one owner device seals in the account's own
// inbox to another owner device's read key, so a device that did not act
// still holds what it needs to: after a rotation, the account's new secret;
// on an issue, the grant's view (its read key, slot and the private fields of
// its scope), so the other device can re-seal to the grant after its own
// rotations, and revoke it. A device can then always read the account, and
// recover it when the other is lost. This goes beyond MIP-0012 and MIP-0013,
// which leave how devices share the account's view to the wallet; it is this
// repository's proposal, beside the grant mailbox (mailbox.ts).
//
// Opening only decrypts: anyone who knows a device's read key can write a
// message that opens. A device takes a secret only if its X25519 public key is
// the account's enc_key on chain, and a grant's view only if it opens the
// grant record's commitments, so a forged message is noise.
//
// A message is one or two 192-byte inbox entries:
//
//   offset  length  field
//   0       1       version = 0x02 (an InboxEntry is 0x01, so coin readers skip it)
//   1       1       suite = 0x01 (X25519 + HKDF-SHA256 + AES-256-GCM)
//   2       1       part: index << 4 | count
//   3       32      ephemeral X25519 public key, the same in every part
//   35      12      AEAD nonce
//   47      16      AEAD tag
//   63      129     ciphertext
//
// key = HKDF-SHA256(ikm = X25519(eph_sk, read_pk), salt = empty,
// info = "kuiralabs:owner:mailbox:v1" || read_pk, L = 32); the associated
// data is version || suite || part || eph_pk || read_pk || account. A grant's
// mailbox reader derives its key with another info, so it opens none of these.
//
// The parts' plaintexts, concatenated in index order, then zero padding:
//   kind 0x01, a secret (one part): kind || the account secret (32)
//   kind 0x02, a grant's view (two parts): kind || grant_id (32) || slot (1)
//     || read_pk (32) || scope_salt (32) || color (32) || recipient_kind (1)
//     || recipient (32) || max_coin_value (u128, 16) || rp_id_hash (32)
//     || caller (32; zero for none, and for a view sealed before the field)
//   kind 0x03, a device's read key (two parts): kind || the device's
//     attestation of it, in the form deviceReadKey.ts sets out

import { aeadKey, aeadOpen, aeadSeal } from '../crypto/aead.ts';
import { INBOX_ENTRY_BYTES } from '../account/recipes.ts';
import { type Bytes32, ascii, bytes32, concat, fixedWidth, hexOf, littleEndian, littleEndianBytes, randomBytes, sha256 } from '../crypto/bytes.ts';
import { x25519KeyPair, x25519PublicOf, x25519Shared } from '../crypto/x25519.ts';
import { type GrantObject, assertRecipientKind, callerCommitOf, callerField, callerFromField, objectCommitPreimage, rpCommitPreimage } from './recipes.ts';
import { readPkHash } from './viewSeal.ts';
import { READ_KEY_ATTESTATION_BYTES, type ReadKeyAttestation, readKeyAttestationBytes, readKeyAttestationFrom, verifyReadKeyAttestation } from './deviceReadKey.ts';
import type { DeviceKey } from '../account/recipes.ts';
import { pointElement } from '../crypto/wire.ts';

const VERSION = 0x02;
const SUITE_X25519_HKDF_SHA256_AES_256_GCM = 0x01;
const INFO_PREFIX = ascii('kuiralabs:owner:mailbox:v1');
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const MAX_COIN_VALUE_BYTES = 16;
const MAX_PARTS = 2;
const EPHEMERAL_AT = 3;
const NONCE_AT = EPHEMERAL_AT + KEY_BYTES;
const TAG_AT = NONCE_AT + NONCE_BYTES;
const CIPHERTEXT_AT = TAG_AT + TAG_BYTES;
const PART_PLAINTEXT_BYTES = INBOX_ENTRY_BYTES - CIPHERTEXT_AT;

const KIND_SECRET = 0x01;
const KIND_GRANT = 0x02;
const KIND_DEVICE = 0x03;
const ARM_CODE_V1 = 0;

// What another device tells this one about a grant it issued: what the
// record on chain does not show.
export type OwnerGrantView = {
  readonly grantId: Bytes32;
  readonly slot: number;
  readonly readPk: Bytes32;
  readonly salt: Bytes32;
  readonly object: GrantObject;
  readonly rpIdHash: Bytes32;
  readonly caller?: Bytes32;
};

export type OwnerMessage =
  | { readonly kind: 'secret'; readonly secret: Bytes32 }
  | { readonly kind: 'grant'; readonly view: OwnerGrantView }
  | { readonly kind: 'device'; readonly attestation: ReadKeyAttestation };

const messageKey = (shared: Uint8Array, readPk: Bytes32): Uint8Array => aeadKey(shared, concat(INFO_PREFIX, bytes32(readPk, 'read_pk')));

const associatedData = (part: number, ephemeral: Uint8Array, readPk: Bytes32, account: Bytes32): Uint8Array =>
  concat(Uint8Array.of(VERSION, SUITE_X25519_HKDF_SHA256_AES_256_GCM, part), ephemeral, bytes32(readPk, 'read_pk'), bytes32(account, 'account'));

// The inbox entries carrying `fields` to the device whose read key is `readPk`.
const seal = (readPk: Bytes32, account: Bytes32, fields: Uint8Array): Uint8Array[] => {
  const count = Math.ceil(fields.length / PART_PLAINTEXT_BYTES);
  const plaintext = new Uint8Array(count * PART_PLAINTEXT_BYTES);
  plaintext.set(fields);
  const ephemeral = x25519KeyPair();
  const shared = x25519Shared(ephemeral.secret, readPk);
  if (shared === undefined) throw new Error('invalid_request: the shared secret with the device\'s read key is all zero');
  const key = messageKey(shared, readPk);
  const ephemeralPk = ephemeral.public;
  return Array.from({ length: count }, (_, index) => {
    const part = (index << 4) | count;
    const nonce = randomBytes(NONCE_BYTES);
    const chunk = plaintext.subarray(index * PART_PLAINTEXT_BYTES, (index + 1) * PART_PLAINTEXT_BYTES);
    const { ciphertext, tag } = aeadSeal(key, nonce, associatedData(part, ephemeralPk, readPk, account), chunk);
    return concat(Uint8Array.of(VERSION, SUITE_X25519_HKDF_SHA256_AES_256_GCM, part), ephemeralPk, nonce, tag, ciphertext);
  });
};

// Seals the account secret `encSecret` to the owner device whose read key is
// `readPk`, on `account`: the inbox entries to append.
export const sealOwnerSecret = (readPk: Bytes32, account: Bytes32, encSecret: Bytes32): Uint8Array[] =>
  seal(readPk, account, concat(Uint8Array.of(KIND_SECRET), bytes32(encSecret, 'account encryption secret')));

// Seals a device's attested read key to the owner device whose read key is
// `readPk`, on `account`: so that device seals the account's secret to it too.
export const sealOwnerDevice = (readPk: Bytes32, account: Bytes32, attestation: ReadKeyAttestation): Uint8Array[] =>
  seal(readPk, account, concat(Uint8Array.of(KIND_DEVICE), readKeyAttestationBytes(attestation)));

// Seals a grant's view to the owner device whose read key is `readPk`, on `account`.
export const sealOwnerGrant = (readPk: Bytes32, account: Bytes32, view: OwnerGrantView): Uint8Array[] => {
  if (!Number.isInteger(view.slot) || view.slot < 0 || view.slot > 0xff) throw new Error(`invalid_request: slot ${view.slot} is not a byte`);
  return seal(
    readPk,
    account,
    concat(
      Uint8Array.of(KIND_GRANT),
      bytes32(view.grantId, 'grant_id'),
      Uint8Array.of(view.slot),
      bytes32(view.readPk, 'read_pk'),
      bytes32(view.salt, 'scope_salt'),
      bytes32(view.object.color, 'color'),
      Uint8Array.of(assertRecipientKind(view.object.recipientKind)),
      bytes32(view.object.recipient, 'recipient'),
      littleEndianBytes(view.object.maxCoinValue, MAX_COIN_VALUE_BYTES),
      bytes32(view.rpIdHash, 'rp_id_hash'),
      callerField(view.caller),
    ),
  );
};

// The attestation after the kind byte: its arm byte gives its length, and
// the rest is padding.
const decodeDevice = (plaintext: Uint8Array): OwnerMessage | undefined => {
  const length = READ_KEY_ATTESTATION_BYTES[plaintext[1] === ARM_CODE_V1 ? 'v1' : 'k1'];
  if (!plaintext.subarray(1 + length).every((byte) => byte === 0)) return undefined;
  const attestation = readKeyAttestationFrom(plaintext.slice(1, 1 + length));
  return attestation === undefined ? undefined : { kind: 'device', attestation };
};

const decode = (plaintext: Uint8Array): OwnerMessage | undefined => {
  let at = 1;
  const take = (length: number): Uint8Array => plaintext.slice(at, (at += length));
  const isPaddedFrom = (from: number): boolean => plaintext.subarray(from).every((byte) => byte === 0);
  if (plaintext[0] === KIND_SECRET) {
    const secret = take(KEY_BYTES);
    return isPaddedFrom(at) ? { kind: 'secret', secret } : undefined;
  }
  if (plaintext[0] === KIND_DEVICE) return decodeDevice(plaintext);
  if (plaintext[0] !== KIND_GRANT) return undefined;
  const grantId = take(KEY_BYTES);
  const slot = take(1)[0] ?? 0;
  const readPk = take(KEY_BYTES);
  const salt = take(KEY_BYTES);
  const color = take(KEY_BYTES);
  const kind = take(1)[0] ?? -1;
  const recipient = take(KEY_BYTES);
  const maxCoinValue = littleEndian(take(MAX_COIN_VALUE_BYTES));
  const rpIdHash = take(KEY_BYTES);
  const caller = callerFromField(take(KEY_BYTES));
  if (!isPaddedFrom(at)) return undefined;
  let recipientKind: GrantObject['recipientKind'];
  try {
    recipientKind = assertRecipientKind(kind);
  } catch {
    return undefined;
  }
  return { kind: 'grant', view: { grantId, slot, readPk, salt, object: { color, recipientKind, recipient, maxCoinValue }, rpIdHash, ...(caller === undefined ? {} : { caller }) } };
};

// Every message sealed to the device whose read secret is `readSecret` among
// `entries` (the inbox, in order), oldest first. A message counts when every
// part has opened under one ephemeral key. Opened only: what a message is
// worth is checked against the chain (currentSecretFrom, grantViewsFrom).
export const openOwnerMessages = (readSecret: Bytes32, account: Bytes32, entries: readonly Uint8Array[]): OwnerMessage[] => {
  const readPk = x25519PublicOf(readSecret);
  const parts = new Map<string, (Uint8Array | undefined)[]>();
  const order: string[] = [];
  for (const entry of entries) {
    fixedWidth(INBOX_ENTRY_BYTES, entry, 'inbox entry');
    if (entry[0] !== VERSION || entry[1] !== SUITE_X25519_HKDF_SHA256_AES_256_GCM) continue;
    const part = entry[2] ?? 0;
    const index = part >> 4;
    const count = part & 0x0f;
    if (count < 1 || count > MAX_PARTS || index >= count) continue;
    const ephemeralPk = entry.slice(EPHEMERAL_AT, NONCE_AT);
    const shared = x25519Shared(readSecret, ephemeralPk);
    if (shared === undefined) continue;
    const plaintext = aeadOpen(messageKey(shared, readPk), entry.subarray(NONCE_AT, TAG_AT), associatedData(part, ephemeralPk, readPk, account), entry.subarray(CIPHERTEXT_AT), entry.subarray(TAG_AT, CIPHERTEXT_AT));
    if (plaintext === undefined) continue;
    const ephemeral = `${hexOf(ephemeralPk)}:${count}`;
    const slots = parts.get(ephemeral) ?? new Array<Uint8Array | undefined>(count).fill(undefined);
    if (!parts.has(ephemeral)) order.push(ephemeral);
    slots[index] = plaintext;
    parts.set(ephemeral, slots);
  }
  const messages: OwnerMessage[] = [];
  for (const ephemeral of order) {
    const slots = parts.get(ephemeral) ?? [];
    if (slots.some((slot) => slot === undefined)) continue;
    const message = decode(concat(...slots.filter((slot): slot is Uint8Array => slot !== undefined)));
    if (message !== undefined) messages.push(message);
  }
  return messages;
};

// The newest secret sealed to this device whose public key is `encKey`, the
// account's enc_key on chain; undefined when none is.
export const currentSecretFrom = (readSecret: Bytes32, account: Bytes32, entries: readonly Uint8Array[], encKey: Bytes32): Bytes32 | undefined =>
  openOwnerMessages(readSecret, account, entries)
    .flatMap((message) => (message.kind === 'secret' ? [message.secret] : []))
    .reverse()
    .find((secret) => hexOf(x25519PublicOf(secret)) === hexOf(encKey));

// What a grant's record on chain commits to: its salted commitments and the read key's hash.
export type OwnerGrantAnchor = { readonly objectCommit: Bytes32; readonly rpCommit: Bytes32; readonly callerCommit: Bytes32; readonly readPkHash: Bytes32 };

const isSame = (a: Uint8Array, b: Uint8Array): boolean => hexOf(a) === hexOf(b);

// Every grant view sealed to this device that its record vouches for: the
// record `anchorOf` names for its grant id opens with the view's salt, object,
// rp_id_hash, caller and read key. A grant with no record (`anchorOf` undefined) is
// passed by; for a grant viewed more than once, the newest is kept.
export const grantViewsFrom = (
  readSecret: Bytes32,
  account: Bytes32,
  entries: readonly Uint8Array[],
  anchorOf: (grantId: Bytes32) => OwnerGrantAnchor | undefined,
): OwnerGrantView[] => {
  const views = new Map<string, OwnerGrantView>();
  for (const message of openOwnerMessages(readSecret, account, entries)) {
    if (message.kind !== 'grant') continue;
    const { view } = message;
    const anchor = anchorOf(view.grantId);
    if (anchor === undefined) continue;
    const vouched =
      isSame(sha256(objectCommitPreimage(view.salt, view.object)), anchor.objectCommit) &&
      isSame(sha256(rpCommitPreimage(view.salt, view.rpIdHash)), anchor.rpCommit) &&
      isSame(callerCommitOf(view.salt, view.caller), anchor.callerCommit) &&
      isSame(readPkHash(view.readPk), anchor.readPkHash);
    if (vouched) views.set(hexOf(view.grantId), view);
  }
  return [...views.values()];
};

const deviceKeyId = (key: DeviceKey): string => `${key.arm}:${pointElement(key.pk).join(',')}`;

// The read key of every other owner device sealed to this one, signed by its
// device and that device still live on the account (`isLive`, which the
// reader checks on chain): one per device, the newest. A forged message, or
// one from a device since removed, is passed by.
export const deviceReadKeysFrom = (
  readSecret: Bytes32,
  account: Bytes32,
  entries: readonly Uint8Array[],
  isLive: (key: DeviceKey) => boolean,
): ReadKeyAttestation[] => {
  const attested = new Map<string, ReadKeyAttestation>();
  for (const message of openOwnerMessages(readSecret, account, entries)) {
    if (message.kind !== 'device') continue;
    const { attestation } = message;
    if (verifyReadKeyAttestation(attestation) && isLive(attestation.key)) attested.set(deviceKeyId(attestation.key), attestation);
  }
  return [...attested.values()];
};
