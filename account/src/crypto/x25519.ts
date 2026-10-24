// X25519 (RFC 7748) on raw 32-byte keys, over noble-curves. The account
// encryption key (MIP-0012 section 6.4) and a grantee's read key (grants
// draft section 8) are both X25519 keys. A secret is any 32 bytes: it is
// clamped where it is used, as RFC 7748 section 5 sets out.

import { x25519 } from '@noble/curves/ed25519.js';
import { type Bytes32, bytes32, littleEndian } from './bytes.ts';

const KEY_BYTES = 32;
const FIELD_PRIME = 2n ** 255n - 19n;
const TOP_BIT = 0x80;

export type X25519KeyPair = { readonly secret: Bytes32; readonly public: Bytes32 };

// A fresh key pair, as raw 32-byte keys.
export const x25519KeyPair = (): X25519KeyPair => {
  const secret = x25519.utils.randomSecretKey();
  return { secret, public: x25519.getPublicKey(secret) };
};

// X25519(secret, 9): the public key of a raw secret.
export const x25519PublicOf = (secret: Bytes32): Bytes32 => x25519.getPublicKey(bytes32(secret, 'X25519 secret key'));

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
// contributory check). noble-curves makes that check itself and throws;
// either way the answer is undefined.
export const x25519Shared = (secret: Bytes32, publicKey: Bytes32): Uint8Array | undefined => {
  let shared: Uint8Array;
  try {
    shared = x25519.getSharedSecret(bytes32(secret, 'X25519 secret key'), bytes32(publicKey, 'X25519 public key'));
  } catch {
    return undefined;
  }
  return shared.every((byte) => byte === 0) ? undefined : shared;
};
