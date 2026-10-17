// The review's findings on the TypeScript crypto, each kept as a test: a
// key off the JubJub curve admits forgeries unless refused, a response at or
// above r_J is not the signer's form, and values outside a type's range are
// refused at runtime as well as by the type.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  FIELD_MODULUS,
  JUBJUB_GENERATOR,
  JUBJUB_ORDER,
  type Point,
  assertEnvelope,
  assertRecipientKind,
  concat,
  fieldPower,
  jubjubMul,
  jubjubSignatureFromWire,
  k1SecretKey,
  keyRefusal,
  littleEndian,
  littleEndianBytes,
  sha256,
  signK1Digest,
  signV1,
  u64,
  v1PublicKey,
  v1SecretKey,
  verifyV1,
} from '../src/index.ts';

const Q = FIELD_MODULUS.v1;
// A primitive cube root of unity: 7 generates the multiplicative group and
// 3 divides q - 1.
const OMEGA = fieldPower(7n, (Q - 1n) / 3n);
// (0, ω) is not on the curve, yet under the addition law c·(0, ω) = (0, ω^c):
// for c ≡ 0 (mod 3) it acts as the identity, and anyone can sign for it.
const CUBE_KEY: Point = { x: 0n, y: OMEGA };

// A challenge below r_J whose value is 0 mod 3, found by trying preimages.
const challengeDivisibleByThree = (): Uint8Array => {
  for (let i = 0n; ; i++) {
    const h = sha256(u64(i));
    const c = littleEndian(h);
    if (c < JUBJUB_ORDER && c % 3n === 0n) return h;
  }
};

describe('v1: points off the curve', () => {
  it('ω is a primitive cube root of unity, and (0, ω) is off the curve', () => {
    assert.equal(fieldPower(OMEGA, 3n), 1n);
    assert.notEqual(OMEGA, 1n);
  });

  it('refuses the forgery a key off the curve would otherwise admit', () => {
    const s = 12345n;
    const forged = { sigR: jubjubMul(JUBJUB_GENERATOR, s), s };
    assert.equal(verifyV1(CUBE_KEY, challengeDivisibleByThree(), forged), false);
  });

  it('the key guard refuses keys off the curve', () => {
    assert.equal(keyRefusal({ arm: 'v1', pk: CUBE_KEY }), 'v1 point not on the curve');
    assert.equal(keyRefusal({ arm: 'v1', pk: { x: 0n, y: 0n } }), 'v1 point not on the curve');
    assert.equal(keyRefusal({ arm: 'k1', pk: { x: 1n, y: 1n } }), 'k1 point not on the curve');
  });

  it('refuses a non-canonical coordinate for R', () => {
    const sk = v1SecretKey();
    const pk = v1PublicKey(sk);
    const preimage = (sigR: Point, grindNonce: bigint): Uint8Array => concat(sha256(u64(grindNonce)), littleEndianBytes(sigR.x, 32));
    const { sigR, s, grindNonce } = signV1(sk, preimage);
    const h = sha256(preimage(sigR, grindNonce));
    assert.equal(verifyV1(pk, h, { sigR, s }), true, 'the honest signature verifies');
    assert.equal(verifyV1(pk, h, { sigR: { x: sigR.x + Q, y: sigR.y }, s }), false);
  });
});

describe('v1: the response', () => {
  const sk = v1SecretKey();
  const pk = v1PublicKey(sk);
  const preimage = (sigR: Point, grindNonce: bigint): Uint8Array => concat(littleEndianBytes(sigR.x, 32), u64(grindNonce));
  const { sigR, s, grindNonce } = signV1(sk, preimage);
  const h = sha256(preimage(sigR, grindNonce));

  it('verifies below r_J, and not as s + r_J, which the equation alone accepts', () => {
    assert.equal(verifyV1(pk, h, { sigR, s }), true);
    assert.equal(verifyV1(pk, h, { sigR, s: s + JUBJUB_ORDER }), false);
  });

  it('the wire form refuses a response at or above r_J', () => {
    const hex = (value: bigint): string => Buffer.from(littleEndianBytes(value, 32)).toString('hex');
    assert.throws(() => jubjubSignatureFromWire(hex(sigR.x) + hex(sigR.y) + hex(s + JUBJUB_ORDER)), /at or above r_J/);
  });
});

describe('values outside their type', () => {
  it('an ECDSA digest is exactly 32 bytes', () => {
    assert.throws(() => signK1Digest(k1SecretKey(), new Uint8Array(31)), /must be 32 bytes/);
  });

  // Recipes call these on every envelope and recipient kind they encode, so
  // a value that slipped past the type (from JSON or a wire form) is refused.
  it('an envelope other than 0 or 1 is refused', () => {
    assert.equal(assertEnvelope(1), 1);
    assert.throws(() => assertEnvelope(2), /not filed/);
  });

  it('a recipient kind other than 0 to 3 is refused', () => {
    assert.equal(assertRecipientKind(3), 3);
    assert.throws(() => assertRecipientKind(4), /not defined/);
  });

  it('a scalar at or above 2^256 is refused', () => {
    assert.throws(() => jubjubMul(JUBJUB_GENERATOR, 1n << 256n), /out of range/);
  });
});
