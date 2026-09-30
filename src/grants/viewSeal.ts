// Read-scope delegation (grants draft section 8): the grantee's `read_pk`,
// the `read_pk_hash` a read grant stores, and GrantViewSeal v1, the 94-byte
// container that carries the account encryption secret to that key.
//
//   offset  length  field
//   0       1       version = 0x01
//   1       1       suite = 0x01 (X25519 + HKDF-SHA256 + AES-256-GCM)
//   2       32      ephemeral X25519 public key
//   34      12      AEAD nonce
//   46      16      AEAD tag
//   62      32      ciphertext of the account encryption secret
//
// key = HKDF-SHA256(ikm = X25519(eph_sk, read_pk), salt = empty,
// info = "midnight:account:grant:view:v1" || grant_id, L = 32); the
// associated data is version || suite || eph_pk || grant_id || account.

import { createCipheriv, createDecipheriv, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto';
import { type Bytes32, ascii, bytes32, concat, sha256 } from '../crypto/bytes.ts';
import { rawX25519PublicKey, x25519KeyRefusal, x25519PrivateKey, x25519PublicOf, x25519Shared } from '../crypto/x25519.ts';

export const GRANT_VIEW_SEAL_BYTES = 94;

const VERSION = 0x01;
const SUITE_X25519_HKDF_SHA256_AES_256_GCM = 0x01;
const INFO_PREFIX = ascii('midnight:account:grant:view:v1');
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

const EPHEMERAL_AT = 2;
const NONCE_AT = EPHEMERAL_AT + KEY_BYTES;
const TAG_AT = NONCE_AT + NONCE_BYTES;
const CIPHERTEXT_AT = TAG_AT + TAG_BYTES;

const header = Uint8Array.of(VERSION, SUITE_X25519_HKDF_SHA256_AES_256_GCM);

// Section 8 item 1: a canonical encoding of a point outside the small
// subgroup, or `invalid_request`. The all-zero shared secret is refused where
// the secret is derived.
export const readPkRefusal = (readPk: Uint8Array): string | undefined => x25519KeyRefusal(readPk);

export const readPkHash = (readPk: Bytes32): Bytes32 => sha256(bytes32(readPk, 'read_pk'));

const sealKey = (shared: Uint8Array, grantId: Bytes32): Buffer =>
  Buffer.from(hkdfSync('sha256', shared, new Uint8Array(0), concat(INFO_PREFIX, bytes32(grantId, 'grant_id')), KEY_BYTES));

const associatedData = (ephemeral: Bytes32, grantId: Bytes32, account: Bytes32): Uint8Array =>
  concat(header, ephemeral, bytes32(grantId, 'grant_id'), bytes32(account, 'account'));

// Seals the account encryption secret to `readPk` for the grant `grantId` on
// `account`.
export const sealView = (readPk: Bytes32, grantId: Bytes32, account: Bytes32, encSecret: Bytes32): Uint8Array => {
  const refusal = readPkRefusal(readPk);
  if (refusal !== undefined) throw new Error(`invalid_request: ${refusal}`);
  const ephemeral = generateKeyPairSync('x25519');
  const shared = x25519Shared(ephemeral.privateKey, readPk);
  if (shared === undefined) throw new Error('invalid_request: the shared secret with read_pk is all zero');
  const ephemeralPk = rawX25519PublicKey(ephemeral.publicKey);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', sealKey(shared, grantId), nonce).setAAD(associatedData(ephemeralPk, grantId, account));
  const ciphertext = Buffer.concat([cipher.update(bytes32(encSecret, 'account encryption secret')), cipher.final()]);
  return concat(header, ephemeralPk, nonce, cipher.getAuthTag(), ciphertext);
};

// Opens a seal with the grantee's read secret. Readers check the length
// before the version, so an InboxEntry is never parsed as a seal; any
// failure is `undefined`.
export const openView = (readSecret: Bytes32, grantId: Bytes32, account: Bytes32, seal: Uint8Array): Bytes32 | undefined => {
  if (seal.length !== GRANT_VIEW_SEAL_BYTES) return undefined;
  if (seal[0] !== VERSION || seal[1] !== SUITE_X25519_HKDF_SHA256_AES_256_GCM) return undefined;
  const ephemeralPk = seal.slice(EPHEMERAL_AT, NONCE_AT);
  const shared = x25519Shared(x25519PrivateKey(readSecret), ephemeralPk);
  if (shared === undefined) return undefined;
  const decipher = createDecipheriv('aes-256-gcm', sealKey(shared, grantId), seal.subarray(NONCE_AT, TAG_AT)).setAAD(
    associatedData(ephemeralPk, grantId, account),
  );
  decipher.setAuthTag(seal.subarray(TAG_AT, CIPHERTEXT_AT));
  try {
    return new Uint8Array(Buffer.concat([decipher.update(seal.subarray(CIPHERTEXT_AT)), decipher.final()]));
  } catch {
    return undefined;
  }
};

// Section 8 item 3: the capability is live only when the delivered secret is
// the account's current `enc_key`; a mismatch is a faulty or compromised
// authoriser.
export const viewMatchesEncKey = (encSecret: Bytes32, encKey: Bytes32): boolean =>
  Buffer.from(x25519PublicOf(encSecret)).equals(Buffer.from(encKey));
