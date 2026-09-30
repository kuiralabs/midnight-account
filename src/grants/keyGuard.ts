// Section 3.3: grantee key validation, "exactly the following and no more".
// The contract cannot do the issuing half (`issue_grant` never sees the key),
// so an authoriser runs this before it derives a `grant_id`; the grant_id
// recipe itself accepts the JubJub identity and yields a well-formed id.

import type { Arm, Point } from './curves.ts';
import { JUBJUB_COFACTOR, isJubjubIdentity, jubjubMul } from './jubjub.ts';

export type KeyRefusal = 'k1 point at infinity' | 'v1 small-order point';

export const keyRefusal = ({ arm, pk }: { readonly arm: Arm; readonly pk: Point }): KeyRefusal | undefined => {
  if (arm === 'k1') return pk.x === 0n && pk.y === 0n ? 'k1 point at infinity' : undefined;
  // [8]P != O: refuses the identity and the whole 8-torsion.
  return isJubjubIdentity(jubjubMul(pk, JUBJUB_COFACTOR)) ? 'v1 small-order point' : undefined;
};
