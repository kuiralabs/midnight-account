// ECDSA over secp256k1. Signing is noble-curves' RFC 6979 with added entropy
// (hedged), over a 32-byte digest the caller supplies. Verification of a
// message runs on OpenSSL, behind node:crypto, an independent stack that
// enforces no low-S rule, so both forms of `s` verify.

import { createPublicKey, verify } from 'node:crypto';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { type Bytes32, bytes32, concat, littleEndian, littleEndianBytes } from './bytes.ts';
import { COORDINATE_BYTES, FIELD_MODULUS, type Point } from './curves.ts';
import type { K1Signature } from './wire.ts';

// SEC 1 uncompressed: 0x04, then x and y big-endian.
const UNCOMPRESSED_PREFIX = 0x04;

const bigEndian = (value: bigint): Uint8Array => littleEndianBytes(value, COORDINATE_BYTES).reverse();

const bigEndianValue = (bytes: Uint8Array): bigint => littleEndian(bytes.slice().reverse());

const base64url = (value: bigint): string => Buffer.from(bigEndian(value)).toString('base64url');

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

// ECDSA-SHA256 over `message`. Throws on a key that is not a point of
// secp256k1: that is a malformed key, not a signature that fails to verify.
export const verifyK1Message = (pk: Point, message: Uint8Array, signature: K1Signature): boolean => {
  const key = createPublicKey({ key: { kty: 'EC', crv: 'secp256k1', x: base64url(pk.x), y: base64url(pk.y) }, format: 'jwk' });
  return verify('sha256', message, { key, dsaEncoding: 'ieee-p1363' }, concat(bigEndian(signature.r), bigEndian(signature.s)));
};
