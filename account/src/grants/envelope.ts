// The k1 grantee's digest selector (grants draft section 3.1): envelope 0
// signs H(h), envelope 1 signs H("midnight_signed_message:32:" || h), the dApp
// connector's `signData` prefix. No other envelope is filed. A k1 owner device
// signs its challenge under an envelope too (MIP-0030 section 2), the one its
// device entry binds; k1 never signs a raw challenge.

import { type Bytes32, ascii, bytes32, concat, sha256 } from '../crypto/bytes.ts';
import type { Point } from '../crypto/curves.ts';
import { signK1Digest, verifyK1Message } from '../crypto/k1.ts';
import type { K1Signature } from '../crypto/wire.ts';

export const ENVELOPES = [0, 1] as const;
export type Envelope = (typeof ENVELOPES)[number];

export const ENVELOPE_1_PREFIX = 'midnight_signed_message:32:';
const ENVELOPE_1_PREFIX_BYTES = ascii(ENVELOPE_1_PREFIX);

// The type admits 0 and 1 only; values arriving from outside the type system
// (JSON, a wire form) are checked here too.
export const assertEnvelope = (envelope: number): Envelope => {
  const known = ENVELOPES.find((candidate) => candidate === envelope);
  if (known === undefined) throw new Error(`envelope ${envelope} is not filed`);
  return known;
};

export const envelopeMessage = (envelope: Envelope, h: Bytes32): Uint8Array =>
  assertEnvelope(envelope) === 0 ? bytes32(h, 'h') : concat(ENVELOPE_1_PREFIX_BYTES, bytes32(h, 'h'));

export const envelopeDigest = (envelope: Envelope, h: Bytes32): Bytes32 => sha256(envelopeMessage(envelope, h));

export type K1Grantee = { readonly pk: Point; readonly envelope: Envelope };

export const signK1Grant = (sk: Uint8Array, envelope: Envelope, h: Bytes32): K1Signature => signK1Digest(sk, envelopeDigest(envelope, h));

// Checked under the envelope the grant was issued to, which `grant_id` binds.
export const verifyK1Grant = ({ pk, envelope }: K1Grantee, h: Bytes32, signature: K1Signature): boolean =>
  verifyK1Message(pk, envelopeMessage(envelope, h), signature);
