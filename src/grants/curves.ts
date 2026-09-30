// The two grantee curves that ship (draft MIP section 3.1): k1 is secp256k1,
// v1 is JubJub. Points are affine; each arm's base field bounds its
// coordinates.

export const ARMS = ['k1', 'v1'] as const;

export type Arm = (typeof ARMS)[number];

export type Point = { readonly x: bigint; readonly y: bigint };

// secp256k1's base field for k1; for v1 the BLS12-381 scalar field, which is
// JubJub's base field.
export const FIELD_MODULUS: Readonly<Record<Arm, bigint>> = {
  k1: 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn,
  v1: 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n,
};
