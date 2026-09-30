// ECDSA over secp256k1 for the k1 arm. Two digests are in use, and the texts
// fix which is which:
// - the k1 device arm (schemes draft 2.2 and 4.2) verifies the 32-byte
//   challenge `h` itself as the digest;
// - the k1 grant arm (grants draft 3.1 and 6.2) verifies
//   `envelope_digest(envelope, h)`, that is ECDSA-SHA256 over `h` (envelope 0)
//   or over the connector-prefixed `h` (envelope 1).
// Signing is noble-curves' RFC 6979 with added entropy (hedged). Grantee
// verification runs on OpenSSL, behind node:crypto, an independent stack;
// both forms of `s` MUST verify (grants draft 3.4), and OpenSSL enforces no
// low-S rule.

import { createPublicKey, verify } from 'node:crypto';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { concat, littleEndian, littleEndianBytes } from './bytes.ts';
import type { Point } from './curves.ts';
import { type Bytes32, type Envelope, type K1GrantKey, envelopeDigest, envelopeMessage } from './recipes.ts';
import type { K1Signature } from './wire.ts';

const COORDINATE_BYTES = 32;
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

// ECDSA with `digest` as the value to sign, not hashed again.
export const signK1Digest = (sk: Uint8Array, digest: Bytes32): K1Signature => {
  const compact = secp256k1.sign(digest, sk, { prehash: false, extraEntropy: true });
  return { r: bigEndianValue(compact.subarray(0, COORDINATE_BYTES)), s: bigEndianValue(compact.subarray(COORDINATE_BYTES)) };
};

// The grant arm's signature over a challenge, under the grantee's envelope.
export const signK1Grant = (sk: Uint8Array, envelope: Envelope, h: Bytes32): K1Signature => signK1Digest(sk, envelopeDigest(envelope, h));

// The key carries its envelope, as `grant_id` binds it, so a signature is
// checked under the envelope the grant was issued to. Throws on a key that is
// not a point of secp256k1: that is a malformed key, not a signature that
// fails to verify.
export const verifyK1 = ({ pk, envelope }: Omit<K1GrantKey, 'arm'>, h: Bytes32, signature: K1Signature): boolean => {
  const key = createPublicKey({ key: { kty: 'EC', crv: 'secp256k1', x: base64url(pk.x), y: base64url(pk.y) }, format: 'jwk' });
  // node:crypto hashes the message with SHA-256, so it is given the bytes
  // whose hash is the envelope digest.
  return verify('sha256', envelopeMessage(envelope, h), { key, dsaEncoding: 'ieee-p1363' }, concat(bigEndian(signature.r), bigEndian(signature.s)));
};
