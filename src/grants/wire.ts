// Wire forms of keys and signatures (draft MIP, section 3.4). Keys travel as
// 128 hex characters, affine x then y, each a 32-byte little-endian integer.
// A coordinate at or above its field's modulus is not the encoding of any
// point and is rejected, never reduced.

import { concat, fromHex, littleEndian, littleEndianBytes } from './bytes.ts';
import { type Arm, FIELD_MODULUS, type Point } from './curves.ts';

const COORDINATE_BYTES = 32;

export type K1Signature = { readonly r: bigint; readonly s: bigint };

// `r` is the announcement point R, which a challenge binds as `sig_r`.
export type JubjubSignature = { readonly r: Point; readonly s: bigint };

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

// A point as a preimage element: the two coordinates, x then y, 64 bytes.
export const pointElement = (point: Point): Uint8Array =>
  concat(littleEndianBytes(point.x, COORDINATE_BYTES), littleEndianBytes(point.y, COORDINATE_BYTES));

// k1: 128 hex, r then s, each a 32-byte little-endian integer.
export const k1SignatureFromWire = (hex: string): K1Signature => {
  const bytes = fromHex(hex, 2 * COORDINATE_BYTES);
  return { r: littleEndian(bytes.subarray(0, COORDINATE_BYTES)), s: littleEndian(bytes.subarray(COORDINATE_BYTES)) };
};

// v1: 192 hex, R.x then R.y then s, each 32 bytes little-endian.
export const jubjubSignatureFromWire = (hex: string): JubjubSignature => {
  const bytes = fromHex(hex, 3 * COORDINATE_BYTES);
  return { r: pointAt('v1', bytes), s: littleEndian(bytes.subarray(2 * COORDINATE_BYTES)) };
};
