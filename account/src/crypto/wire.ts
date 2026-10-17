// Wire forms of keys and signatures (grants draft section 3.4). Keys travel as
// 128 hex characters, affine x then y, each a 32-byte little-endian integer.
// A coordinate at or above its field's modulus is not the encoding of any
// point and is rejected, never reduced.

import { type Bytes32, concat, fromHex, littleEndian, littleEndianBytes } from './bytes.ts';
import { type Arm, COORDINATE_BYTES, FIELD_MODULUS, type Point } from './curves.ts';
import { JUBJUB_ORDER } from './jubjub.ts';

export type K1Signature = { readonly r: bigint; readonly s: bigint };

// A JubJub Schnorr signature: the announcement R, which a challenge binds as
// `sig_r`, and the response.
export type JubjubSignature = { readonly sigR: Point; readonly s: bigint };

const canonicalCoordinate = (arm: Arm, bytes: Uint8Array): bigint => {
  const value = littleEndian(bytes);
  if (value >= FIELD_MODULUS[arm]) throw new Error(`${arm} coordinate at or above the field modulus is not a point encoding`);
  return value;
};

// The point whose x and y are the first 64 bytes of `bytes`.
const pointAt = (arm: Arm, bytes: Uint8Array): Point => ({
  x: canonicalCoordinate(arm, bytes.subarray(0, COORDINATE_BYTES)),
  y: canonicalCoordinate(arm, bytes.subarray(COORDINATE_BYTES, 2 * COORDINATE_BYTES)),
});

export const pointFromWire = (arm: Arm, hex: string): Point => pointAt(arm, fromHex(hex, 2 * COORDINATE_BYTES));

// A point's coordinates as preimage elements, each 32 bytes little-endian.
export const pointCoordinates = (point: Point): readonly [Bytes32, Bytes32] => [
  littleEndianBytes(point.x, COORDINATE_BYTES),
  littleEndianBytes(point.y, COORDINATE_BYTES),
];

// A point as one preimage element: x then y, 64 bytes.
export const pointElement = (point: Point): Uint8Array => concat(...pointCoordinates(point));

// k1: 128 hex, r then s, each a 32-byte little-endian integer.
export const k1SignatureFromWire = (hex: string): K1Signature => {
  const bytes = fromHex(hex, 2 * COORDINATE_BYTES);
  return { r: littleEndian(bytes.subarray(0, COORDINATE_BYTES)), s: littleEndian(bytes.subarray(COORDINATE_BYTES)) };
};

// v1: 192 hex, R.x then R.y then s, each 32 bytes little-endian, with `s`
// below r_J.
export const jubjubSignatureFromWire = (hex: string): JubjubSignature => {
  const bytes = fromHex(hex, 3 * COORDINATE_BYTES);
  const s = littleEndian(bytes.subarray(2 * COORDINATE_BYTES));
  if (s >= JUBJUB_ORDER) throw new Error('v1 response at or above r_J');
  return { sigR: pointAt('v1', bytes), s };
};
