// Section 3.3 key validation and section 3.4 wire rules, on keys built from
// the curve itself rather than from Passport's fixtures.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ARMS,
  FIELD_MODULUS,
  JUBJUB_IDENTITY,
  hexOf,
  isOnJubjub,
  jubjubAdd,
  jubjubGenerator,
  keyRefusal,
  littleEndianBytes,
  pointElement,
  pointFromWire,
} from '../src/grants/index.ts';
import { fixtureKeyHex } from './vectorCases.ts';

const ORDER_TWO = { x: 0n, y: FIELD_MODULUS.v1 - 1n };
const k1Key = fixtureKeyHex('k1');
const v1Key = fixtureKeyHex('v1');

describe('v1 key guard: [8]P != O and no more', () => {
  it('refuses the identity', () => {
    assert.equal(keyRefusal({ arm: 'v1', pk: JUBJUB_IDENTITY }), 'v1 small-order point');
  });

  it('refuses a point of order two', () => {
    assert.ok(isOnJubjub(ORDER_TWO));
    assert.equal(keyRefusal({ arm: 'v1', pk: ORDER_TWO }), 'v1 small-order point');
  });

  it('accepts the generator', () => {
    assert.equal(keyRefusal({ arm: 'v1', pk: jubjubGenerator }), undefined);
  });

  it('accepts a point outside the prime-order subgroup whose [8]-multiple is not O, as the text specifies', () => {
    const mixed = jubjubAdd(jubjubGenerator, ORDER_TWO);
    assert.ok(isOnJubjub(mixed));
    assert.equal(keyRefusal({ arm: 'v1', pk: mixed }), undefined);
  });
});

describe('k1 key guard', () => {
  it('refuses the coordinate pair (0, 0)', () => {
    assert.equal(keyRefusal({ arm: 'k1', pk: { x: 0n, y: 0n } }), 'k1 point at infinity');
  });

  it("accepts Passport's k1 key", () => {
    assert.equal(keyRefusal({ arm: 'k1', pk: pointFromWire('k1', k1Key) }), undefined);
  });
});

describe('wire coordinates', () => {
  it("the fixtures' v1 key of sk = 1 is the generator", () => {
    assert.deepEqual(pointFromWire('v1', v1Key), jubjubGenerator);
  });

  it('round-trips a key through its preimage element', () => {
    assert.equal(hexOf(pointElement(pointFromWire('v1', v1Key))), v1Key);
  });

  for (const arm of ARMS) {
    it(`${arm}: a coordinate equal to the field modulus is refused, not reduced`, () => {
      const atModulus = hexOf(littleEndianBytes(FIELD_MODULUS[arm], 32));
      assert.throws(() => pointFromWire(arm, atModulus + atModulus.replace(/./g, '0')), /field modulus/);
    });
  }

  it("a k1 key presented as a v1 key is refused by the encoder, as section 3.4 says", () => {
    assert.throws(() => pointFromWire('v1', k1Key), /field modulus/);
  });
});
