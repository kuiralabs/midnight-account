// ECDSA over secp256k1, on noble-curves. Signing is RFC 6979 with added
// entropy (hedged), over a 32-byte digest the caller supplies. Verification
// enforces no low-S rule, so both forms of `s` verify, as the grants draft
// requires (noble-curves and RustCrypto's k256 refuse a high `s` unless told
// otherwise). The tests check it against OpenSSL, an independent stack.

import { secp256k1 } from '@noble/curves/secp256k1.js';
import { type Bytes32, bytes32, concat, littleEndian, littleEndianBytes, sha256 } from './bytes.ts';
import { COORDINATE_BYTES, FIELD_MODULUS, type Point } from './curves.ts';
import type { K1Signature } from './wire.ts';

// SEC 1 uncompressed: 0x04, then x and y big-endian.
const UNCOMPRESSED_PREFIX = 0x04;

const bigEndian = (value: bigint): Uint8Array => littleEndianBytes(value, COORDINATE_BYTES).reverse();

const bigEndianValue = (bytes: Uint8Array): bigint => littleEndian(bytes.slice().reverse());

export const k1SecretKey = (): Uint8Array => secp256k1.utils.randomSecretKey();

export const k1PublicKey = (sk: Uint8Array): Point => {
  const sec1 = secp256k1.getPublicKey(sk, false);
  if (sec1[0] !== UNCOMPRESSED_PREFIX) throw new Error('not an uncompressed SEC 1 key');
  return { x: bigEndianValue(sec1.subarray(1, 1 + COORDINATE_BYTES)), y: bigEndianValue(sec1.subarray(1 + COORDINATE_BYTES)) };
};

// SEC 1 point validation: coordinates in range and on y^2 = x^3 + 7.
export const isOnSecp256k1 = ({ x, y }: Point): boolean => {
  const p = FIELD_MODULUS.k1;
  return x >= 0n && x < p && y >= 0n && y < p && (y * y - (x * x * x + 7n)) % p === 0n;
};

// ECDSA with `digest` as the value signed, not hashed again.
export const signK1Digest = (sk: Uint8Array, digest: Bytes32): K1Signature => {
  const compact = secp256k1.sign(bytes32(digest, 'digest'), sk, { prehash: false, extraEntropy: true });
  return { r: bigEndianValue(compact.subarray(0, COORDINATE_BYTES)), s: bigEndianValue(compact.subarray(COORDINATE_BYTES)) };
};

const SIGNATURE_RANGE = secp256k1.Point.CURVE().n;

// ECDSA-SHA256 over `message`. Throws on a key that is not a point of
// secp256k1: that is a malformed key, not a signature that fails to verify.
// An `r` or `s` outside [1, n) verifies nothing.
export const verifyK1Message = (pk: Point, message: Uint8Array, signature: K1Signature): boolean => {
  if (!isOnSecp256k1(pk)) throw new Error('k1 point not on the curve');
  const inRange = (value: bigint): boolean => value > 0n && value < SIGNATURE_RANGE;
  if (!inRange(signature.r) || !inRange(signature.s)) return false;
  const sec1 = concat(Uint8Array.of(UNCOMPRESSED_PREFIX), bigEndian(pk.x), bigEndian(pk.y));
  return secp256k1.verify(concat(bigEndian(signature.r), bigEndian(signature.s)), sha256(message), sec1, { prehash: false, lowS: false });
};
