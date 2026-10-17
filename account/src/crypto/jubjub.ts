// JubJub, the twisted Edwards curve -x^2 + y^2 = 1 + d x^2 y^2 over the
// BLS12-381 scalar field. MIP-0013 section 2 fixes the subgroup order r_J and
// the cofactor 8; G is the generator of Compact's `ecMulGenerator`. Points are
// affine at the API; arithmetic runs in extended coordinates (X:Y:Z:T, with
// x = X/Z, y = Y/Z, xy = T/Z) so a scalar multiplication inverts once.

import { FIELD_MODULUS, type Point, pointsEqual } from './curves.ts';

const Q = FIELD_MODULUS.v1;

export const JUBJUB_ORDER = 0x0e7db4ea6533afa906673b0101343b00a6682093ccc81082d0970e5ed6f72cb7n;
export const JUBJUB_COFACTOR = 8n;

// Every scalar this library multiplies by is below 2^256: secrets and
// responses below r_J, challenges below the field modulus.
const SCALAR_BITS = 256;

const mod = (value: bigint): bigint => ((value % Q) + Q) % Q;

// Exponentiation in the base field.
export const fieldPower = (base: bigint, exponent: bigint): bigint => {
  let result = 1n;
  let square = mod(base);
  for (let e = exponent; e > 0n; e >>= 1n) {
    if (e & 1n) result = (result * square) % Q;
    square = (square * square) % Q;
  }
  return result;
};

// Q is prime, so a^(Q-2) is a^-1.
const inverse = (value: bigint): bigint => {
  if (mod(value) === 0n) throw new Error('no inverse of zero');
  return fieldPower(value, Q - 2n);
};

const D = mod(-10240n * inverse(10241n));

export const JUBJUB_IDENTITY: Point = { x: 0n, y: 1n };

export const JUBJUB_GENERATOR: Point = {
  x: 28336281903124990867587793011069573392383982287722241916350956173377953689573n,
  y: 39385640392217313770878525135509063452020585410343666726093009378539878503883n,
};

export const isOnJubjub = ({ x, y }: Point): boolean => {
  const xx = (x * x) % Q;
  const yy = (y * y) % Q;
  return mod(yy - xx) === mod(1n + D * xx * yy);
};

// On the curve, with each coordinate in its canonical range: the only points
// the runtime and the circuit accept, and so the only ones a verifier may.
export const isCanonicalJubjubPoint = (point: Point): boolean =>
  point.x >= 0n && point.x < Q && point.y >= 0n && point.y < Q && isOnJubjub(point);

type Extended = { readonly X: bigint; readonly Y: bigint; readonly Z: bigint; readonly T: bigint };

const extended = ({ x, y }: Point): Extended => ({ X: x, Y: y, Z: 1n, T: (x * y) % Q });

const affine = ({ X, Y, Z }: Extended): Point => {
  const zInverse = inverse(Z);
  return { x: (X * zInverse) % Q, y: (Y * zInverse) % Q };
};

// The unified addition law for a = -1 (Hisil, Wong, Carter and Dawson 2008).
// It is complete on the curve, since d is not a square, so doubling and the
// identity need no special case. Off the curve it is not a group law; callers
// that take points from outside check them first.
const add = (p: Extended, r: Extended): Extended => {
  const a = (p.X * r.X) % Q;
  const b = (p.Y * r.Y) % Q;
  const c = (((D * p.T) % Q) * r.T) % Q;
  const d = (p.Z * r.Z) % Q;
  const e = mod((p.X + p.Y) * (r.X + r.Y) - a - b);
  const f = mod(d - c);
  const g = mod(d + c);
  const h = mod(b + a);
  return { X: (e * f) % Q, Y: (g * h) % Q, Z: (f * g) % Q, T: (e * h) % Q };
};

export const jubjubAdd = (p: Point, r: Point): Point => affine(add(extended(p), extended(r)));

// Double-and-always-add over a fixed 256 bits, selecting the sum on 1-bits,
// so the sequence of curve operations does not depend on the scalar's length
// or weight. BigInt arithmetic itself is not constant-time: this code is a
// reference and test signer, not a hardened one.
export const jubjubMul = (point: Point, scalar: bigint): Point => {
  if (scalar < 0n || scalar >= 1n << BigInt(SCALAR_BITS)) throw new Error('scalar out of range');
  const base = extended(point);
  let result = extended(JUBJUB_IDENTITY);
  for (let bit = SCALAR_BITS - 1; bit >= 0; bit--) {
    result = add(result, result);
    const sum = add(result, base);
    result = (scalar >> BigInt(bit)) & 1n ? sum : result;
  }
  return affine(result);
};

export const isJubjubIdentity = (point: Point): boolean => pointsEqual(point, JUBJUB_IDENTITY);
