// A device's code: its arm, public key and read key in one line a person can
// carry between machines, `mn-device:<arm>:<x>:<y>:<read key>`, the
// coordinates big-endian, each field 32 bytes of hex. `mn` made the form, and
// every owner app speaks it, so a device made in one is added from another.
// The read key is where the account's secret is sealed to the device. It is
// public: it names the device, it does not let anyone act as it or read for it.
//
// The code a new device shows to be added carries one more field, its
// signature of its read key (the attestation the owner-device mailbox
// carries, deviceReadKey.ts), so the device adding it can tell the account's
// other devices of it: `mn-device:<arm>:<x>:<y>:<read key>:<signature>`, the
// signature as the attestation's bytes hold it. A signature is drawn fresh
// each time, so codes are compared and kept without it (`identityCodeOf`).

import type { DeviceKey } from '../account/recipes.ts';
import type { Arm } from '../crypto/curves.ts';
import { concat, fromHex, hexOf, littleEndian, littleEndianBytes } from '../crypto/bytes.ts';
import { type ReadKeyAttestation, attestationHeadBytes, attestationSignatureBytes, readKeyAttestationFrom } from './deviceReadKey.ts';

export const DEVICE_CODE_PREFIX = 'mn-device';
const DEVICE_CODE = /^mn-device:(v1|k1):([0-9a-f]{64}):([0-9a-f]{64}):([0-9a-f]{64})(?::([0-9a-f]+))?$/;
const COORDINATE_BYTES = 32;
// A code names no envelope: a k1 key held by an owner app signs in envelope 0.
const CODE_K1_ENVELOPE = 0;

export type DeviceCode = {
  readonly key: DeviceKey;
  readonly readKey: Uint8Array;
  readonly attestation?: ReadKeyAttestation;
};

const bigEndianHex = (value: bigint): string => hexOf(littleEndianBytes(value, COORDINATE_BYTES).reverse());
const fromBigEndianHex = (hex: string): bigint => littleEndian(fromHex(hex, COORDINATE_BYTES).reverse());

const keyOf = (arm: Arm, pk: DeviceKey['pk']): DeviceKey => (arm === 'k1' ? { arm, pk, envelope: CODE_K1_ENVELOPE } : { arm, pk });

export const deviceCodeOf = (key: Pick<DeviceKey, 'arm' | 'pk'>, readKey: Uint8Array): string =>
  `${DEVICE_CODE_PREFIX}:${key.arm}:${bigEndianHex(key.pk.x)}:${bigEndianHex(key.pk.y)}:${hexOf(readKey)}`;

// The code a device shows to be added: its code and its signature of its read key.
export const joinCodeOf = (attestation: ReadKeyAttestation): string =>
  `${deviceCodeOf(attestation.key, attestation.readKey)}:${hexOf(attestationSignatureBytes(attestation.signature))}`;

// The device a code names, with its attestation when the code carries a
// signature; undefined when it is not a code. Whether the signature verifies
// is verifyReadKeyAttestation's.
export const parseDeviceCode = (code: string): DeviceCode | undefined => {
  const match = DEVICE_CODE.exec(code.trim());
  if (match === null) return undefined;
  const [, arm, x, y, readKeyHex, signatureHex] = match as unknown as [string, Arm, string, string, string, string | undefined];
  const key = keyOf(arm, { x: fromBigEndianHex(x), y: fromBigEndianHex(y) });
  const readKey = fromHex(readKeyHex, 32);
  if (signatureHex === undefined) return { key, readKey };
  if (signatureHex.length % 2 !== 0) return undefined;
  const attestation = readKeyAttestationFrom(concat(attestationHeadBytes(key, readKey), fromHex(signatureHex, signatureHex.length / 2)));
  return attestation === undefined ? undefined : { key, readKey, attestation };
};

// The code as kept and compared: without its signature. Undefined when it is not a code.
export const identityCodeOf = (code: string): string | undefined => {
  const parsed = parseDeviceCode(code);
  return parsed === undefined ? undefined : deviceCodeOf(parsed.key, parsed.readKey);
};
