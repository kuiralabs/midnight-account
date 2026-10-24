// An owner device's attestation of its read key in the owner-device mailbox:
// the device key's signature over the read key it reads with. The mailbox
// takes a message from anyone who knows a device's read key, so a read key
// that another device should seal the account's secret to cannot be taken on
// a message's word: it is taken only when the device it names signed it, and
// only while that device is live on the account (which the reader checks on
// chain). A removed device's attestation is then worth nothing, and a
// depositor cannot name a read key of its own. This is this repository's
// proposal, beside the owner-device mailbox (ownerMailbox.ts).
//
// The preimage is [DST, <key>, read_pk, <tail>], framed as the account's
// device challenges are: the coordinates on k1, `sig_r` then the key on
// JubJub; at the end, `grind_nonce` on JubJub. It names no account: a device
// key is enrolled on the account it was made for, and its read key is its own
// wherever the key is live.

import { ARM_MARKER, type DeviceKey, type Signer, challengeFraming, dst } from '../account/recipes.ts';
import { type Bytes32, bytes32, concat, littleEndian, littleEndianBytes, sha256 } from '../crypto/bytes.ts';
import type { Point } from '../crypto/curves.ts';
import { pointElement } from '../crypto/wire.ts';
import { signV1, verifyV1 } from '../crypto/v1.ts';
import { assertEnvelope, signK1Grant, verifyK1Grant } from './envelope.ts';
import type { PaymentSignature } from '../x402/authorisation.ts';

export const deviceReadKeyTag = (arm: DeviceKey['arm']): string => `kuiralabs:owner:device-read-key:${ARM_MARKER[arm]}v1`;

// The signature, per arm: the JubJub arm's carries its announcement and
// grinding nonce, as its challenges bind them. The same shape as a payment's.
export type DeviceKeySignature = PaymentSignature;

export type ReadKeyAttestation = { readonly key: DeviceKey; readonly readKey: Bytes32; readonly signature: DeviceKeySignature };

export const readKeyAttestationPreimage = (signer: Signer, readKey: Bytes32): Uint8Array => {
  const { key, tail } = challengeFraming(signer);
  return concat(dst(deviceReadKeyTag(signer.arm)), key, bytes32(readKey, 'read_pk'), tail);
};

// Whether `attestation` is signed by the device key it names over the read
// key it names. Whether that device is live is the reader's check.
export const verifyReadKeyAttestation = ({ key, readKey, signature }: ReadKeyAttestation): boolean => {
  if (signature.arm === 'v1' && key.arm === 'v1') {
    const signer: Signer = { arm: 'v1', pk: key.pk, sigR: signature.sigR, grindNonce: signature.grindNonce };
    return verifyV1(key.pk, sha256(readKeyAttestationPreimage(signer, readKey)), { sigR: signature.sigR, s: signature.s });
  }
  if (signature.arm === 'k1' && key.arm === 'k1') {
    return verifyK1Grant({ pk: key.pk, envelope: key.envelope }, sha256(readKeyAttestationPreimage({ arm: 'k1', pk: key.pk }, readKey)), { r: signature.r, s: signature.s });
  }
  return false;
};

// The attestation by the device's secret key: a JubJub scalar on v1, 32
// bytes on k1 (signed under the envelope its entry binds).
export const attestReadKey = (sk: bigint | Uint8Array, key: DeviceKey, readKey: Bytes32): ReadKeyAttestation => {
  if (key.arm === 'v1') {
    if (typeof sk !== 'bigint') throw new Error('a v1 device key is a JubJub scalar');
    const { sigR, s, grindNonce } = signV1(sk, (announcement, grind) => readKeyAttestationPreimage({ arm: 'v1', pk: key.pk, sigR: announcement, grindNonce: grind }, readKey));
    return { key, readKey, signature: { arm: 'v1', sigR, s, grindNonce } };
  }
  if (typeof sk === 'bigint') throw new Error('a k1 device key is 32 bytes');
  const { r, s } = signK1Grant(sk, key.envelope, sha256(readKeyAttestationPreimage({ arm: 'k1', pk: key.pk }, readKey)));
  return { key, readKey, signature: { arm: 'k1', r, s } };
};

// The attestation as bytes, the one form the owner-device mailbox and a
// device code carry:
//   arm (1: 0 JubJub, 1 secp256k1) || envelope (1; 0 on JubJub)
//     || pk (x || y, 64) || read_pk (32) || on JubJub sig_r (64) || s (32)
//     || grind_nonce (u64, 8), on secp256k1 r (32) || s (32)
// with integers little-endian.
const ARM_CODE: Readonly<Record<DeviceKey['arm'], number>> = { v1: 0, k1: 1 };
const COORDINATE_BYTES = 32;
const SCALAR_BYTES = 32;
const GRIND_NONCE_BYTES = 8;
const HEAD_BYTES = 2 + 2 * COORDINATE_BYTES + 32;
export const READ_KEY_ATTESTATION_BYTES: Readonly<Record<DeviceKey['arm'], number>> = {
  v1: HEAD_BYTES + 2 * COORDINATE_BYTES + SCALAR_BYTES + GRIND_NONCE_BYTES,
  k1: HEAD_BYTES + 2 * SCALAR_BYTES,
};

// The head of the form: what is signed for, the key and the read key.
export const attestationHeadBytes = (key: DeviceKey, readKey: Bytes32): Uint8Array =>
  concat(Uint8Array.of(ARM_CODE[key.arm], key.arm === 'k1' ? assertEnvelope(key.envelope) : 0), pointElement(key.pk), bytes32(readKey, 'read_pk'));

// The rest of the form: the signature.
export const attestationSignatureBytes = (signature: DeviceKeySignature): Uint8Array =>
  signature.arm === 'v1'
    ? concat(pointElement(signature.sigR), littleEndianBytes(signature.s, SCALAR_BYTES), littleEndianBytes(signature.grindNonce, GRIND_NONCE_BYTES))
    : concat(littleEndianBytes(signature.r, SCALAR_BYTES), littleEndianBytes(signature.s, SCALAR_BYTES));

export const readKeyAttestationBytes = ({ key, readKey, signature }: ReadKeyAttestation): Uint8Array =>
  concat(attestationHeadBytes(key, readKey), attestationSignatureBytes(signature));

// The attestation `bytes` encode, read whole; undefined when they are not one
// (an unknown arm or envelope, or the wrong length). Whether it verifies is
// verifyReadKeyAttestation's.
export const readKeyAttestationFrom = (bytes: Uint8Array): ReadKeyAttestation | undefined => {
  let at = 0;
  const take = (length: number): Uint8Array => bytes.slice(at, (at += length));
  const point = (): Point => ({ x: littleEndian(take(COORDINATE_BYTES)), y: littleEndian(take(COORDINATE_BYTES)) });
  const [armCode, envelopeCode] = take(2);
  const arm = armCode === ARM_CODE.v1 ? 'v1' : armCode === ARM_CODE.k1 ? 'k1' : undefined;
  if (arm === undefined || bytes.length !== READ_KEY_ATTESTATION_BYTES[arm]) return undefined;
  const pk = point();
  const readKey = take(32);
  if (arm === 'v1') {
    if (envelopeCode !== 0) return undefined;
    const sigR = point();
    const s = littleEndian(take(SCALAR_BYTES));
    return { key: { arm, pk }, readKey, signature: { arm, sigR, s, grindNonce: littleEndian(take(GRIND_NONCE_BYTES)) } };
  }
  let envelope: ReturnType<typeof assertEnvelope>;
  try {
    envelope = assertEnvelope(envelopeCode ?? -1);
  } catch {
    return undefined;
  }
  const r = littleEndian(take(SCALAR_BYTES));
  return { key: { arm, pk, envelope }, readKey, signature: { arm, r, s: littleEndian(take(SCALAR_BYTES)) } };
};
