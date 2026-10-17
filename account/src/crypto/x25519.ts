// X25519 (RFC 7748) on raw 32-byte keys, over node:crypto, which speaks DER.
// The account encryption key (MIP-0012 section 6.4) and a grantee's read key
// (grants draft section 8) are both X25519 keys.

import { createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { type Bytes32, bytes32, littleEndian } from './bytes.ts';

const KEY_BYTES = 32;
const FIELD_PRIME = 2n ** 255n - 19n;
const TOP_BIT = 0x80;

// The raw key inside the DER forms node:crypto speaks.
const SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');

export const x25519PublicKey = (raw: Bytes32): KeyObject =>
  createPublicKey({ key: Buffer.concat([SPKI_PREFIX, bytes32(raw, 'X25519 public key')]), format: 'der', type: 'spki' });

export const x25519PrivateKey = (raw: Bytes32): KeyObject =>
  createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, bytes32(raw, 'X25519 secret key')]), format: 'der', type: 'pkcs8' });

export const rawX25519PublicKey = (key: KeyObject): Bytes32 => new Uint8Array(key.export({ format: 'der', type: 'spki' }).subarray(-KEY_BYTES));

export type X25519KeyPair = { readonly secret: Bytes32; readonly public: Bytes32 };

// A fresh key pair, as raw 32-byte keys.
export const x25519KeyPair = (): X25519KeyPair => {
  const { privateKey, publicKey } = generateKeyPairSync('x25519');
  return { secret: new Uint8Array(privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-KEY_BYTES)), public: rawX25519PublicKey(publicKey) };
};

// X25519(secret, 9): the public key of a raw secret.
export const x25519PublicOf = (secret: Bytes32): Bytes32 => rawX25519PublicKey(createPublicKey(x25519PrivateKey(secret)));

// The u-coordinates of the points of order 1, 2, 4 and 8 that have a
// canonical encoding (RFC 7748 section 5): 0, 1, the two of order 8, and
// p - 1. The other known low-order encodings are p, p + 1 and these with the
// top bit set, none of them canonical.
const LOW_ORDER_U = new Set([
  0n,
  1n,
  325606250916557431795983626356110631294008115727848805560023387167927233504n,
  39382357235489614581723060781553021112529911719440698176882885853963445705823n,
  FIELD_PRIME - 1n,
]);

// Why a public key is refused, or undefined when it is a canonical encoding of
// a point outside the small subgroup.
export const x25519KeyRefusal = (raw: Uint8Array): string | undefined => {
  if (raw.length !== KEY_BYTES) return `an X25519 key is ${KEY_BYTES} bytes, not ${raw.length}`;
  if ((raw[KEY_BYTES - 1] & TOP_BIT) !== 0) return 'non-canonical X25519 key: the top bit is set';
  const u = littleEndian(raw);
  if (u >= FIELD_PRIME) return 'non-canonical X25519 key: u is not below p';
  if (LOW_ORDER_U.has(u)) return 'X25519 key of low order';
  return undefined;
};

// The shared secret, refused when it is all zero (RFC 7748 section 6.1, the
// contributory check). OpenSSL makes that check itself and fails the
// derivation; either way the answer is undefined.
export const x25519Shared = (secret: KeyObject, publicKey: Bytes32): Uint8Array | undefined => {
  const peer = x25519PublicKey(publicKey);
  let shared: Buffer;
  try {
    shared = diffieHellman({ privateKey: secret, publicKey: peer });
  } catch {
    return undefined;
  }
  return shared.every((byte) => byte === 0) ? undefined : new Uint8Array(shared);
};
