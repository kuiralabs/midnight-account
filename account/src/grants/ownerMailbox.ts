// The owner-device mailbox: after a rotation, the account's new encryption
// secret sealed in the account's own inbox to each other owner device's read
// key, as the grant mailbox seals it to each grantee. A second device that
// was not the one rotating learns the secret from chain, so it can always
// read the account, and recover it when the other device is lost. This goes
// beyond MIP-0012 and MIP-0013, which leave how devices share the account's
// view to the wallet; it is this repository's proposal.
//
// Opening only decrypts: anyone who knows a device's read key can write a
// message that opens. A device takes a secret only if its X25519 public key
// is the account's enc_key on chain, which only the current secret's holder
// can make so, so a forged message is noise.
//
// A message is one 192-byte inbox entry:
//
//   offset  length  field
//   0       1       version = 0x02 (an InboxEntry is 0x01, so coin readers skip it)
//   1       1       suite = 0x01 (X25519 + HKDF-SHA256 + AES-256-GCM)
//   2       1       part = 0x01 (index 0 of 1; a grant's message has 2, so its readers skip it)
//   3       32      ephemeral X25519 public key
//   35      12      AEAD nonce
//   47      16      AEAD tag
//   63      129     ciphertext: the account secret (32) || zero padding
//
// key = HKDF-SHA256(ikm = X25519(eph_sk, read_pk), salt = empty,
// info = "kuiralabs:owner:mailbox:v1" || read_pk, L = 32); the associated
// data is version || suite || part || eph_pk || read_pk || account.

import { createCipheriv, createDecipheriv, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto';
import { INBOX_ENTRY_BYTES } from '../account/recipes.ts';
import { type Bytes32, ascii, bytes32, concat, fixedWidth, hexOf } from '../crypto/bytes.ts';
import { rawX25519PublicKey, x25519PrivateKey, x25519PublicOf, x25519Shared } from '../crypto/x25519.ts';

const VERSION = 0x02;
const SUITE_X25519_HKDF_SHA256_AES_256_GCM = 0x01;
const PART = 0x01;
const INFO_PREFIX = ascii('kuiralabs:owner:mailbox:v1');
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const EPHEMERAL_AT = 3;
const NONCE_AT = EPHEMERAL_AT + KEY_BYTES;
const TAG_AT = NONCE_AT + NONCE_BYTES;
const CIPHERTEXT_AT = TAG_AT + TAG_BYTES;
const PLAINTEXT_BYTES = INBOX_ENTRY_BYTES - CIPHERTEXT_AT;

const messageKey = (shared: Uint8Array, readPk: Bytes32): Buffer =>
  Buffer.from(hkdfSync('sha256', shared, new Uint8Array(0), concat(INFO_PREFIX, bytes32(readPk, 'read_pk')), KEY_BYTES));

const associatedData = (ephemeral: Uint8Array, readPk: Bytes32, account: Bytes32): Uint8Array =>
  concat(Uint8Array.of(VERSION, SUITE_X25519_HKDF_SHA256_AES_256_GCM, PART), ephemeral, bytes32(readPk, 'read_pk'), bytes32(account, 'account'));

// Seals the account secret `encSecret` to the owner device whose read key is
// `readPk`, on `account`: the inbox entry to append.
export const sealOwnerSecret = (readPk: Bytes32, account: Bytes32, encSecret: Bytes32): Uint8Array => {
  const ephemeral = generateKeyPairSync('x25519');
  const shared = x25519Shared(ephemeral.privateKey, readPk);
  if (shared === undefined) throw new Error('invalid_request: the shared secret with the device\'s read key is all zero');
  const ephemeralPk = rawX25519PublicKey(ephemeral.publicKey);
  const plaintext = new Uint8Array(PLAINTEXT_BYTES);
  plaintext.set(bytes32(encSecret, 'account encryption secret'));
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', messageKey(shared, readPk), nonce).setAAD(associatedData(ephemeralPk, readPk, account));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return concat(Uint8Array.of(VERSION, SUITE_X25519_HKDF_SHA256_AES_256_GCM, PART), ephemeralPk, nonce, cipher.getAuthTag(), ciphertext);
};

// Every account secret sealed to the device whose read secret is
// `readSecret` among `entries` (the inbox, in order), oldest first. Opened
// only: what a secret is worth is checked against enc_key (currentSecretFrom).
export const openOwnerSecrets = (readSecret: Bytes32, account: Bytes32, entries: readonly Uint8Array[]): Bytes32[] => {
  const readPk = x25519PublicOf(readSecret);
  const opened: Bytes32[] = [];
  for (const entry of entries) {
    fixedWidth(INBOX_ENTRY_BYTES, entry, 'inbox entry');
    if (entry[0] !== VERSION || entry[1] !== SUITE_X25519_HKDF_SHA256_AES_256_GCM || entry[2] !== PART) continue;
    const ephemeralPk = entry.slice(EPHEMERAL_AT, NONCE_AT);
    const shared = x25519Shared(x25519PrivateKey(readSecret), ephemeralPk);
    if (shared === undefined) continue;
    const decipher = createDecipheriv('aes-256-gcm', messageKey(shared, readPk), entry.subarray(NONCE_AT, TAG_AT)).setAAD(associatedData(ephemeralPk, readPk, account));
    decipher.setAuthTag(entry.subarray(TAG_AT, CIPHERTEXT_AT));
    let plaintext: Uint8Array;
    try {
      plaintext = new Uint8Array(Buffer.concat([decipher.update(entry.subarray(CIPHERTEXT_AT)), decipher.final()]));
    } catch {
      continue;
    }
    if (plaintext.subarray(KEY_BYTES).some((byte) => byte !== 0)) continue;
    opened.push(plaintext.slice(0, KEY_BYTES));
  }
  return opened;
};

// The newest secret sealed to this device whose public key is `encKey`, the
// account's enc_key on chain; undefined when none is.
export const currentSecretFrom = (readSecret: Bytes32, account: Bytes32, entries: readonly Uint8Array[], encKey: Bytes32): Bytes32 | undefined =>
  [...openOwnerSecrets(readSecret, account, entries)].reverse().find((secret) => hexOf(x25519PublicOf(secret)) === hexOf(encKey));
