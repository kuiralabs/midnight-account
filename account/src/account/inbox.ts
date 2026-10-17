// MIP-0012 section 6.4: the InboxEntry, a fixed 192-byte container that seals
// a shielded coin's description to the account's encryption key, so the
// holder of the account encryption secret can rediscover every coin from
// chain data alone (the inbox walk of section 6.5).
//
//   offset  length  field
//   0       1       version = 0x01
//   1       1       suite = 0x01 (X25519 + HKDF-SHA256 + AES-256-GCM)
//   2       32      ephemeral X25519 public key
//   34      12      AEAD nonce
//   46      16      AEAD tag
//   62      80      ciphertext
//   142     50      zero padding
//
// Plaintext: nonce (32) || color (32) || value as unsigned 128-bit big-endian
// (16). The AEAD key is HKDF-SHA256(ikm = X25519(eph_sk, enc_key),
// info = "midnight:custody:inbox:v1") with an empty salt and 32 bytes of
// output; the associated data is the first two container bytes.

import { createCipheriv, createDecipheriv, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto';
import { type Bytes32, ascii, bytes32, concat, fixedWidth, littleEndianBytes } from '../crypto/bytes.ts';
import { type X25519KeyPair, rawX25519PublicKey, x25519KeyPair, x25519PrivateKey, x25519Shared } from '../crypto/x25519.ts';
import { INBOX_ENTRY_BYTES } from './recipes.ts';

const VERSION = 0x01;
const SUITE_X25519_HKDF_SHA256_AES_256_GCM = 0x01;
const INFO = ascii('midnight:custody:inbox:v1');
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const PLAINTEXT_BYTES = 80;
const VALUE_BYTES = 16;

const EPHEMERAL_AT = 2;
const NONCE_AT = EPHEMERAL_AT + KEY_BYTES;
const TAG_AT = NONCE_AT + NONCE_BYTES;
const CIPHERTEXT_AT = TAG_AT + TAG_BYTES;
const PADDING_AT = CIPHERTEXT_AT + PLAINTEXT_BYTES;

// A fresh account encryption key pair, as raw 32-byte keys.
export const accountEncryptionKeyPair = (): X25519KeyPair => x25519KeyPair();

// The coin description an entry seals: a `ShieldedCoinInfo`.
export type SealedCoin = { readonly nonce: Bytes32; readonly color: Bytes32; readonly value: bigint };

const aeadKey = (shared: Uint8Array): Buffer => Buffer.from(hkdfSync('sha256', shared, new Uint8Array(0), INFO, KEY_BYTES));

const header = Uint8Array.of(VERSION, SUITE_X25519_HKDF_SHA256_AES_256_GCM);

export const sealInboxEntry = (encKey: Bytes32, coin: SealedCoin): Uint8Array => {
  const ephemeral = generateKeyPairSync('x25519');
  const shared = x25519Shared(ephemeral.privateKey, encKey);
  if (shared === undefined) throw new Error('enc_key is of low order: no shared secret');
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', aeadKey(shared), nonce).setAAD(header);
  const plaintext = concat(bytes32(coin.nonce, 'coin.nonce'), bytes32(coin.color, 'coin.color'), littleEndianBytes(coin.value, VALUE_BYTES).reverse());
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const entry = new Uint8Array(INBOX_ENTRY_BYTES);
  entry.set(header, 0);
  entry.set(rawX25519PublicKey(ephemeral.publicKey), EPHEMERAL_AT);
  entry.set(nonce, NONCE_AT);
  entry.set(cipher.getAuthTag(), TAG_AT);
  entry.set(ciphertext, CIPHERTEXT_AT);
  return entry;
};

// Readers skip an entry they cannot open, whether its version or suite is
// unknown, its ephemeral key gives no shared secret, or it fails
// authentication: `undefined` is that skip. Deposits are permissionless, so
// any of these can be on chain. The padding is ignored.
export const openInboxEntry = (encSecret: Bytes32, entry: Uint8Array): SealedCoin | undefined => {
  fixedWidth(INBOX_ENTRY_BYTES, entry, 'InboxEntry');
  if (entry[0] !== VERSION || entry[1] !== SUITE_X25519_HKDF_SHA256_AES_256_GCM) return undefined;
  const shared = x25519Shared(x25519PrivateKey(encSecret), entry.slice(EPHEMERAL_AT, NONCE_AT));
  if (shared === undefined) return undefined;
  const decipher = createDecipheriv('aes-256-gcm', aeadKey(shared), entry.subarray(NONCE_AT, TAG_AT)).setAAD(header);
  decipher.setAuthTag(entry.subarray(TAG_AT, CIPHERTEXT_AT));
  let plaintext: Buffer;
  try {
    plaintext = Buffer.concat([decipher.update(entry.subarray(CIPHERTEXT_AT, PADDING_AT)), decipher.final()]);
  } catch {
    return undefined;
  }
  const value = BigInt(`0x${plaintext.subarray(64).toString('hex')}`);
  return { nonce: new Uint8Array(plaintext.subarray(0, 32)), color: new Uint8Array(plaintext.subarray(32, 64)), value };
};
