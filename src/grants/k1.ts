// Verification of a k1 grantee signature (draft MIP section 3.4): ECDSA over
// secp256k1 with SHA-256, over `envelope_digest(envelope, h)`. Both forms of
// `s` MUST verify; OpenSSL, behind node:crypto, enforces no low-S rule.

import { createPublicKey, verify } from 'node:crypto';
import { concat, littleEndianBytes } from './bytes.ts';
import { type Bytes32, type K1GrantKey, envelopeMessage } from './recipes.ts';
import type { K1Signature } from './wire.ts';

const COORDINATE_BYTES = 32;

const bigEndian = (value: bigint): Uint8Array => littleEndianBytes(value, COORDINATE_BYTES).reverse();

const base64url = (value: bigint): string => Buffer.from(bigEndian(value)).toString('base64url');

// The key carries its envelope, as `grant_id` binds it, so a signature is
// checked under the envelope the grant was issued to. Throws on a key that is
// not a point of secp256k1: that is a malformed key, not a signature that
// fails to verify.
export const verifyK1 = ({ pk, envelope }: Omit<K1GrantKey, 'arm'>, h: Bytes32, signature: K1Signature): boolean => {
  const key = createPublicKey({ key: { kty: 'EC', crv: 'secp256k1', x: base64url(pk.x), y: base64url(pk.y) }, format: 'jwk' });
  // node:crypto hashes the message with SHA-256, so it is given the bytes
  // whose hash is the envelope digest.
  return verify('sha256', envelopeMessage(envelope, h), { key, dsaEncoding: 'ieee-p1363' }, concat(bigEndian(signature.r), bigEndian(signature.s)));
};
