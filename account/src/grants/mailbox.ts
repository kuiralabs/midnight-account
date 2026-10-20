// The grant mailbox: the owner's response to a grant request, delivered
// through the account's own inbox and sealed to the grantee's read key. The
// grantee needs nothing but the account address and its own keys to find it.
// This goes beyond the grants draft, which leaves the response channel open
// (section 9.6); it is this repository's proposal.
//
// The response carries what the chain does not show: the scope's salt, its
// object, its rp_id_hash, the caller it is pinned to (grants draft section 9:
// the response keeps the caller restriction) and the account encryption
// secret. Everything else in
// the scope is plaintext in the grant record. `openMailbox` only decrypts:
// nothing authenticates the sender, and anyone who knows read_pk can write a
// message that opens. `verifyMailboxMessage` is what makes a message
// trustworthy, against the record's commitments and the account's enc_key, so
// a forged message is noise. The same sealed message is also the off-chain
// fallback (messages.ts), verified the same way.
//
// A message is two parts, each a 192-byte inbox entry:
//
//   offset  length  field
//   0       1       version = 0x02 (an InboxEntry is 0x01, so coin readers skip a part)
//   1       1       suite = 0x01 (X25519 + HKDF-SHA256 + AES-256-GCM)
//   2       1       part: index << 4 | count
//   3       32      ephemeral X25519 public key, the same in every part
//   35      12      AEAD nonce
//   47      16      AEAD tag
//   63      129     ciphertext
//
// key = HKDF-SHA256(ikm = X25519(eph_sk, read_pk), salt = empty,
// info = "kuiralabs:grant:mailbox:v1" || grant_id, L = 32); the associated
// data is version || suite || part || eph_pk || grant_id || account.
//
// The parts' plaintexts, concatenated in index order (258 bytes):
//   scope_salt (32) || color (32) || recipient_kind (1) || recipient (32)
//   || max_coin_value (u128, 16) || rp_id_hash (32) || account secret (32)
//   || caller (32; zero for none) || zero padding
// A message sealed before the caller field reads as one with no caller.

import { createCipheriv, createDecipheriv, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto';
import { type Bytes32, ascii, bytes32, concat, fixedWidth, hexOf, littleEndian, littleEndianBytes, sha256 } from '../crypto/bytes.ts';
import { rawX25519PublicKey, x25519PrivateKey, x25519PublicOf, x25519Shared } from '../crypto/x25519.ts';
import { INBOX_ENTRY_BYTES } from '../account/recipes.ts';
import { type GrantObject, assertRecipientKind, callerCommitOf, callerField, callerFromField, objectCommitPreimage, rpCommitPreimage } from './recipes.ts';
import { readPkHash } from './viewSeal.ts';

const VERSION = 0x02;
const SUITE_X25519_HKDF_SHA256_AES_256_GCM = 0x01;
const INFO_PREFIX = ascii('kuiralabs:grant:mailbox:v1');
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const MAX_COIN_VALUE_BYTES = 16;

export const MAILBOX_PARTS = 2;

const PART_AT = 2;
const EPHEMERAL_AT = 3;
const NONCE_AT = EPHEMERAL_AT + KEY_BYTES;
const TAG_AT = NONCE_AT + NONCE_BYTES;
const CIPHERTEXT_AT = TAG_AT + TAG_BYTES;
const PART_PLAINTEXT_BYTES = INBOX_ENTRY_BYTES - CIPHERTEXT_AT;
const MESSAGE_PLAINTEXT_BYTES = PART_PLAINTEXT_BYTES * MAILBOX_PARTS;

// What the owner tells the grantee.
export type MailboxMessage = {
  readonly salt: Bytes32;
  readonly object: GrantObject;
  readonly rpIdHash: Bytes32;
  readonly encSecret: Bytes32;
  readonly caller?: Bytes32;
};

const encode = (message: MailboxMessage): Uint8Array => {
  const fields = concat(
    bytes32(message.salt, 'scope_salt'),
    bytes32(message.object.color, 'color'),
    Uint8Array.of(assertRecipientKind(message.object.recipientKind)),
    bytes32(message.object.recipient, 'recipient'),
    littleEndianBytes(message.object.maxCoinValue, MAX_COIN_VALUE_BYTES),
    bytes32(message.rpIdHash, 'rp_id_hash'),
    bytes32(message.encSecret, 'account encryption secret'),
    callerField(message.caller),
  );
  const plaintext = new Uint8Array(MESSAGE_PLAINTEXT_BYTES);
  plaintext.set(fields);
  return plaintext;
};

const decode = (plaintext: Uint8Array): MailboxMessage | undefined => {
  let at = 0;
  const take = (length: number): Uint8Array => plaintext.slice(at, (at += length));
  const salt = take(KEY_BYTES);
  const color = take(KEY_BYTES);
  const kind = take(1)[0];
  const recipient = take(KEY_BYTES);
  const maxCoinValue = littleEndian(take(MAX_COIN_VALUE_BYTES));
  const rpIdHash = take(KEY_BYTES);
  const encSecret = take(KEY_BYTES);
  const caller = callerFromField(take(KEY_BYTES));
  if (kind === undefined || plaintext.subarray(at).some((byte) => byte !== 0)) return undefined;
  let recipientKind: GrantObject['recipientKind'];
  try {
    recipientKind = assertRecipientKind(kind);
  } catch {
    return undefined;
  }
  return { salt, object: { color, recipientKind, recipient, maxCoinValue }, rpIdHash, encSecret, ...(caller === undefined ? {} : { caller }) };
};

const partByte = (index: number): number => (index << 4) | MAILBOX_PARTS;

const mailboxKey = (shared: Uint8Array, grantId: Bytes32): Buffer =>
  Buffer.from(hkdfSync('sha256', shared, new Uint8Array(0), concat(INFO_PREFIX, bytes32(grantId, 'grant_id')), KEY_BYTES));

const associatedData = (part: number, ephemeral: Uint8Array, grantId: Bytes32, account: Bytes32): Uint8Array =>
  concat(Uint8Array.of(VERSION, SUITE_X25519_HKDF_SHA256_AES_256_GCM, part), ephemeral, bytes32(grantId, 'grant_id'), bytes32(account, 'account'));

// Seals a message to `readPk` for the grant `grantId` on `account`: the inbox
// entries to append, in order.
export const sealMailbox = (readPk: Bytes32, grantId: Bytes32, account: Bytes32, message: MailboxMessage): readonly Uint8Array[] => {
  const ephemeral = generateKeyPairSync('x25519');
  const shared = x25519Shared(ephemeral.privateKey, readPk);
  if (shared === undefined) throw new Error('invalid_request: the shared secret with read_pk is all zero');
  const key = mailboxKey(shared, grantId);
  const ephemeralPk = rawX25519PublicKey(ephemeral.publicKey);
  const plaintext = encode(message);
  return Array.from({ length: MAILBOX_PARTS }, (_, index) => {
    const part = partByte(index);
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, nonce).setAAD(associatedData(part, ephemeralPk, grantId, account));
    const chunk = plaintext.subarray(index * PART_PLAINTEXT_BYTES, (index + 1) * PART_PLAINTEXT_BYTES);
    const ciphertext = Buffer.concat([cipher.update(chunk), cipher.final()]);
    return concat(Uint8Array.of(VERSION, SUITE_X25519_HKDF_SHA256_AES_256_GCM, part), ephemeralPk, nonce, cipher.getAuthTag(), ciphertext);
  });
};

type OpenedPart = { readonly index: number; readonly ephemeral: string; readonly plaintext: Uint8Array };

const openPart = (readSecret: Bytes32, grantId: Bytes32, account: Bytes32, entry: Uint8Array): OpenedPart | undefined => {
  fixedWidth(INBOX_ENTRY_BYTES, entry, 'inbox entry');
  if (entry[0] !== VERSION || entry[1] !== SUITE_X25519_HKDF_SHA256_AES_256_GCM) return undefined;
  const part = entry[PART_AT] ?? 0;
  const index = part >> 4;
  if ((part & 0x0f) !== MAILBOX_PARTS || index >= MAILBOX_PARTS) return undefined;
  const ephemeralPk = entry.slice(EPHEMERAL_AT, NONCE_AT);
  const shared = x25519Shared(x25519PrivateKey(readSecret), ephemeralPk);
  if (shared === undefined) return undefined;
  const decipher = createDecipheriv('aes-256-gcm', mailboxKey(shared, grantId), entry.subarray(NONCE_AT, TAG_AT)).setAAD(
    associatedData(part, ephemeralPk, grantId, account),
  );
  decipher.setAuthTag(entry.subarray(TAG_AT, CIPHERTEXT_AT));
  try {
    const plaintext = new Uint8Array(Buffer.concat([decipher.update(entry.subarray(CIPHERTEXT_AT)), decipher.final()]));
    return { index, ephemeral: Buffer.from(ephemeralPk).toString('hex'), plaintext };
  } catch {
    return undefined;
  }
};

// Every complete message for `grantId` among `entries` (the inbox, in
// order), oldest first. A message is complete when every part has opened
// under one ephemeral key; anything else is skipped.
export const openMailbox = (readSecret: Bytes32, grantId: Bytes32, account: Bytes32, entries: readonly Uint8Array[]): readonly MailboxMessage[] => {
  const parts = new Map<string, (Uint8Array | undefined)[]>();
  const order: string[] = [];
  for (const entry of entries) {
    const opened = openPart(readSecret, grantId, account, entry);
    if (opened === undefined) continue;
    const slots = parts.get(opened.ephemeral) ?? new Array<Uint8Array | undefined>(MAILBOX_PARTS).fill(undefined);
    if (!parts.has(opened.ephemeral)) order.push(opened.ephemeral);
    slots[opened.index] = opened.plaintext;
    parts.set(opened.ephemeral, slots);
  }
  const messages: MailboxMessage[] = [];
  for (const ephemeral of order) {
    const slots = parts.get(ephemeral) ?? [];
    if (slots.some((slot) => slot === undefined)) continue;
    const message = decode(concat(...slots.filter((slot): slot is Uint8Array => slot !== undefined)));
    if (message !== undefined) messages.push(message);
  }
  return messages;
};

// What the grant record and the account vouch for: the record's salted
// commitments, its read_pk_hash, and the account's enc_key.
export type MailboxAnchor = {
  readonly objectCommit: Bytes32;
  readonly rpCommit: Bytes32;
  readonly callerCommit: Bytes32;
  readonly readPkHash: Bytes32;
  readonly encKey: Bytes32;
};

const isSame = (a: Uint8Array, b: Uint8Array): boolean => hexOf(a) === hexOf(b);

// A message is trustworthy only if its salt opens the commitments with the
// object, rp_id_hash and caller it carries, the record names this grantee's
// read key, and the secret it carries is the account's current enc_key.
export const verifyMailboxMessage = (message: MailboxMessage, anchor: MailboxAnchor, readSecret: Bytes32): boolean =>
  isSame(sha256(objectCommitPreimage(message.salt, message.object)), anchor.objectCommit) &&
  isSame(sha256(rpCommitPreimage(message.salt, message.rpIdHash)), anchor.rpCommit) &&
  isSame(callerCommitOf(message.salt, message.caller), anchor.callerCommit) &&
  isSame(readPkHash(x25519PublicOf(readSecret)), anchor.readPkHash) &&
  isSame(x25519PublicOf(message.encSecret), anchor.encKey);
