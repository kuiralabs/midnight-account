// The v1 arm's in-circuit Schnorr signature (MIP-0013 sections 5.1 to 5.3):
// signing, challenge grinding and the check, which device and grant seams
// share. The off-chain v1 form of the grants draft section 3.4 (key-prefixed,
// reduced mod r_J) is a different construction and is not this one.

import { createHash, randomBytes } from 'node:crypto';
import { type Bytes32, bytes32, concat, littleEndian, littleEndianBytes, pad, sha256 } from './bytes.ts';
import { FIELD_MODULUS, type Point, pointsEqual } from './curves.ts';
import { JUBJUB_GENERATOR, JUBJUB_IDENTITY, JUBJUB_ORDER, isCanonicalJubjubPoint, jubjubAdd, jubjubMul } from './jubjub.ts';
import type { JubjubSignature } from './wire.ts';

const U64_LIMIT = 1n << 64n;
const SCALAR_BYTES = 32;
const SCALAR_MASK = (1n << 252n) - 1n;
const NONCE_TAG = 'midnight-bench:v1:nonce';

// `c = h as Field`, then `ecMulGenerator(s) == R + ecMul(pk, c)`. The cast is
// range-checked against the field modulus, so an `h` at or above it has no
// `c` and verifies nothing. The key and R must be points of the curve in
// canonical form, as the runtime requires; off the curve the addition law is
// no group law and admits forgeries. The response is below r_J, the form a
// signer produces.
export const verifyV1 = (pk: Point, h: Bytes32, signature: JubjubSignature): boolean => {
  if (!isCanonicalJubjubPoint(pk) || !isCanonicalJubjubPoint(signature.sigR)) return false;
  if (signature.s < 0n || signature.s >= JUBJUB_ORDER) return false;
  const c = littleEndian(bytes32(h, 'h'));
  if (c >= FIELD_MODULUS.v1) return false;
  return pointsEqual(jubjubMul(JUBJUB_GENERATOR, signature.s), jubjubAdd(signature.sigR, jubjubMul(pk, c)));
};

// Section 5.2: the first `grind_nonce` from 0 whose challenge, read
// little-endian, is below r_J. `challengeAt` builds the preimage for a nonce
// and must be a pure function of it.
export const grindNonceFor = (challengeAt: (grindNonce: bigint) => Uint8Array): bigint => {
  for (let grindNonce = 0n; grindNonce < U64_LIMIT; grindNonce++) {
    if (littleEndian(sha256(challengeAt(grindNonce))) < JUBJUB_ORDER) return grindNonce;
  }
  throw new Error('no grind_nonce below 2^64 lands below r_J');
};

// A secret key uniform over [1, r_J), by rejection sampling: r_J is just over
// 2^251.85, so a 252-bit draw lands in range nine times in ten.
export const v1SecretKey = (): bigint => {
  for (;;) {
    const candidate = littleEndian(randomBytes(SCALAR_BYTES)) & SCALAR_MASK;
    if (candidate > 0n && candidate < JUBJUB_ORDER) return candidate;
  }
};

export const v1PublicKey = (sk: bigint): Point => jubjubMul(JUBJUB_GENERATOR, sk);

export type V1Signature = JubjubSignature & { readonly grindNonce: bigint };

// Section 5.3. `challengeFor` builds the call's preimage for an announcement
// and a grinding nonce, and must be a pure function of them. The nonce scalar
// is hedged-deterministic, as S1 recommends: SHA-512 over a tag, the key, 32
// fresh random bytes and the call (its preimage before an announcement
// exists), reduced mod r_J. The randomness guards against a repeated call; the
// key and the call guard against a repeated random draw.
export const signV1 = (sk: bigint, challengeFor: (sigR: Point, grindNonce: bigint) => Uint8Array): V1Signature => {
  const call = challengeFor(JUBJUB_IDENTITY, 0n);
  for (;;) {
    const hedge = createHash('sha512')
      .update(concat(pad(SCALAR_BYTES, NONCE_TAG), littleEndianBytes(sk, SCALAR_BYTES), randomBytes(SCALAR_BYTES), call))
      .digest();
    const r = littleEndian(new Uint8Array(hedge)) % JUBJUB_ORDER;
    if (r === 0n) continue;
    const sigR = jubjubMul(JUBJUB_GENERATOR, r);
    const grindNonce = grindNonceFor((nonce) => challengeFor(sigR, nonce));
    const c = littleEndian(sha256(challengeFor(sigR, grindNonce)));
    return { sigR, s: (r + c * sk) % JUBJUB_ORDER, grindNonce };
  }
};
