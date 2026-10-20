// The grantee's authorisation of an x402 payment: proof that the payer is the
// agent whose grant paid. A coin's opening alone proves nothing about who
// paid: every reader of the account (its other grantees, its owner devices)
// holds the account's encryption secret, so can open the coins it sends,
// payments included, and redeem one first. So the payment also names the
// grant (the account, the grantee key, the origin and the slot, which give the
// grant id that the paying transaction publishes) and is signed by the
// grantee key over the coin's commitment and the resource paid for. Only the
// agent holds that key, and a signature for one resource is worth nothing at
// another. This is this repository's x402 scheme, not part of the grants
// draft.

import { ARM_MARKER, type Signer, challengeFraming, dst } from '../account/recipes.ts';
import { type Bytes32, ascii, bytes32, concat, sha256 } from '../crypto/bytes.ts';
import type { Point } from '../crypto/curves.ts';
import { signV1, verifyV1 } from '../crypto/v1.ts';
import { signK1Grant, verifyK1Grant } from '../grants/envelope.ts';
import { type GrantKey, grantIdPreimage } from '../grants/recipes.ts';

export const paymentAuthorisationTag = (arm: GrantKey['arm']): string => `midnight:x402:payment:${ARM_MARKER[arm]}v1`;

// The grant a payment was made under.
export type PaymentGrant = { readonly account: Bytes32; readonly key: GrantKey; readonly originHash: Bytes32; readonly slot: number };

// The grantee key's signature, per arm: the JubJub arm's carries its
// announcement and grinding nonce, as its challenges bind them.
export type PaymentSignature =
  | { readonly arm: 'v1'; readonly sigR: Point; readonly s: bigint; readonly grindNonce: bigint }
  | { readonly arm: 'k1'; readonly r: bigint; readonly s: bigint };

// [DST, account, <key>, commitment, H(resource), <tail>], framed as the
// account's device challenges are: after the account, the coordinates on k1,
// `sig_r` then the key on JubJub; at the end, `grind_nonce` on JubJub.
export const paymentAuthorisationPreimage = (grant: PaymentGrant, signer: Signer, commitment: Bytes32, resource: string): Uint8Array => {
  const { key, tail } = challengeFraming(signer);
  return concat(dst(paymentAuthorisationTag(grant.key.arm)), bytes32(grant.account, 'account'), key, bytes32(commitment, 'commitment'), sha256(ascii(resource)), tail);
};

export const paymentGrantId = (grant: PaymentGrant): Bytes32 => sha256(grantIdPreimage(grant.account, grant.key, grant.originHash, grant.slot));

// Whether `signature` is the grant key's over this commitment and resource.
export const verifyPaymentAuthorisation = (grant: PaymentGrant, commitment: Bytes32, resource: string, signature: PaymentSignature): boolean => {
  if (signature.arm !== grant.key.arm) return false;
  if (signature.arm === 'v1' && grant.key.arm === 'v1') {
    const signer: Signer = { arm: 'v1', pk: grant.key.pk, sigR: signature.sigR, grindNonce: signature.grindNonce };
    return verifyV1(grant.key.pk, sha256(paymentAuthorisationPreimage(grant, signer, commitment, resource)), { sigR: signature.sigR, s: signature.s });
  }
  if (signature.arm === 'k1' && grant.key.arm === 'k1') {
    const h = sha256(paymentAuthorisationPreimage(grant, { arm: 'k1', pk: grant.key.pk }, commitment, resource));
    return verifyK1Grant({ pk: grant.key.pk, envelope: grant.key.envelope }, h, { r: signature.r, s: signature.s });
  }
  return false;
};

// The grantee's authorisation, by its secret key: a JubJub scalar on v1, 32
// bytes on k1 (signed under the envelope its key was issued with).
export const authorisePayment = (sk: bigint | Uint8Array, grant: PaymentGrant, commitment: Bytes32, resource: string): PaymentSignature => {
  if (grant.key.arm === 'v1') {
    if (typeof sk !== 'bigint') throw new Error('a v1 grantee key is a JubJub scalar');
    const pk = grant.key.pk;
    const { sigR, s, grindNonce } = signV1(sk, (announcement, grind) =>
      paymentAuthorisationPreimage(grant, { arm: 'v1', pk, sigR: announcement, grindNonce: grind }, commitment, resource),
    );
    return { arm: 'v1', sigR, s, grindNonce };
  }
  if (typeof sk === 'bigint') throw new Error('a k1 grantee key is 32 bytes');
  const { r, s } = signK1Grant(sk, grant.key.envelope, sha256(paymentAuthorisationPreimage(grant, { arm: 'k1', pk: grant.key.pk }, commitment, resource)));
  return { arm: 'k1', r, s };
};
