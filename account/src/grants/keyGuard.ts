// Section 3.3: grantee key validation. The contract cannot do the issuing
// half (`issue_grant` never sees the key), so an authoriser runs this before
// it derives a `grant_id`; the grant_id recipe itself accepts the JubJub
// identity and yields a well-formed id.
//
// In circuit the text asks for "exactly the following and no more": the
// point at infinity on k1, [8]P != O on v1. A key that is not a point of its
// curve is also refused here, as the runtime refuses it (v1) or the signature
// arithmetic does (k1): a grant to such a key could never be exercised, and
// off the curve the JubJub group law does not hold, which admits forgeries.

import type { Arm, Point } from '../crypto/curves.ts';
import { JUBJUB_COFACTOR, isCanonicalJubjubPoint, isJubjubIdentity, jubjubMul } from '../crypto/jubjub.ts';
import { isOnSecp256k1 } from '../crypto/k1.ts';

export type KeyRefusal = 'k1 point at infinity' | 'k1 point not on the curve' | 'v1 point not on the curve' | 'v1 small-order point';

export const keyRefusal = ({ arm, pk }: { readonly arm: Arm; readonly pk: Point }): KeyRefusal | undefined => {
  if (arm === 'k1') {
    if (pk.x === 0n && pk.y === 0n) return 'k1 point at infinity';
    return isOnSecp256k1(pk) ? undefined : 'k1 point not on the curve';
  }
  if (!isCanonicalJubjubPoint(pk)) return 'v1 point not on the curve';
  // [8]P != O: refuses the identity and the whole 8-torsion.
  return isJubjubIdentity(jubjubMul(pk, JUBJUB_COFACTOR)) ? 'v1 small-order point' : undefined;
};
