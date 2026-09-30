// The v1 arm's in-circuit Schnorr check and challenge grinding (MIP-0013
// sections 5.1 to 5.3), which the grant seam uses unchanged. The off-chain v1
// form of the draft's section 3.4 (key-prefixed, reduced mod r_J) is a
// different construction and is not this one.

import { littleEndian, sha256 } from './bytes.ts';
import { FIELD_MODULUS, type Point } from './curves.ts';
import { JUBJUB_ORDER, jubjubAdd, jubjubGenerator, jubjubMul } from './jubjub.ts';
import type { Bytes32 } from './recipes.ts';
import type { JubjubSignature } from './wire.ts';

const U64_LIMIT = 1n << 64n;

// `c = h as Field`, then `ecMulGenerator(s) == R + ecMul(pk, c)`. The cast is
// range-checked against the field modulus, so an `h` at or above it has no
// `c` and verifies nothing.
export const verifyV1 = (pk: Point, h: Bytes32, signature: JubjubSignature): boolean => {
  const c = littleEndian(h);
  if (c >= FIELD_MODULUS.v1) return false;
  const left = jubjubMul(jubjubGenerator, signature.s);
  const right = jubjubAdd(signature.r, jubjubMul(pk, c));
  return left.x === right.x && left.y === right.y;
};

// Section 5.2: the first `grind_nonce` from 0 whose challenge, read
// little-endian, is below r_J. `challengeAt` builds the preimage for a nonce.
export const grindNonceFor = (challengeAt: (grindNonce: bigint) => Uint8Array): bigint => {
  for (let grindNonce = 0n; grindNonce < U64_LIMIT; grindNonce++) {
    if (littleEndian(sha256(challengeAt(grindNonce))) < JUBJUB_ORDER) return grindNonce;
  }
  throw new Error('no grind_nonce below 2^64 lands below r_J');
};
