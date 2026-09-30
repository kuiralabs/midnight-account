// JubJub points outside the prime-order subgroup, for the key checks.

import { FIELD_MODULUS, JUBJUB_GENERATOR, type Point, fieldPower, jubjubAdd } from '../src/index.ts';

// (0, -1) has order two.
export const ORDER_TWO: Point = { x: 0n, y: FIELD_MODULUS.v1 - 1n };

// A square root of -1: q - 1 = 2^32 * t with t odd, and 7 generates the
// field's multiplicative group, so 7^(t * 2^30) has order four.
export const SQRT_MINUS_ONE = fieldPower(7n, ((FIELD_MODULUS.v1 - 1n) >> 32n) << 30n);

// (sqrt(-1), 0) has order four.
export const ORDER_FOUR: Point = { x: SQRT_MINUS_ONE, y: 0n };

export const MIXED_ORDER_TWO = jubjubAdd(JUBJUB_GENERATOR, ORDER_TWO);
export const MIXED_ORDER_FOUR = jubjubAdd(JUBJUB_GENERATOR, ORDER_FOUR);
