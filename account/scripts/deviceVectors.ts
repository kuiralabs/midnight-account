// Fixed vectors for joining an account as an owner device, for another
// implementation (Kuira's Swift and Kotlin ports) to check itself against: a
// device's attestation of its read key on both arms (the preimage's digest,
// the signature, the attestation's bytes), its device code and the code it
// shows to be added. Signatures are drawn fresh (hedged), so the vectors are
// written once and kept: test/deviceVectors.test.ts checks every one verifies
// and reads back, and scripts/sealedVectors.ts seals one into the owner-device
// mailbox from the file.
//
//   node scripts/deviceVectors.ts           print new vectors (not the kept ones)
//   node scripts/deviceVectors.ts --write   write test/fixtures/device-v1.json, only where none is kept

import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import {
  type DeviceKey,
  attestReadKey,
  deviceCodeOf,
  hexOf,
  joinCodeOf,
  k1PublicKey,
  readKeyAttestationBytes,
  readKeyAttestationPreimage,
  sha256,
  v1PublicKey,
  x25519PublicOf,
} from '../src/index.ts';
import { JUBJUB_ORDER } from '../src/crypto/jubjub.ts';
import { littleEndian } from '../src/crypto/bytes.ts';

export const DEVICE_VECTORS_PATH = new URL('../test/fixtures/device-v1.json', import.meta.url);

const fixed = (label: string): Uint8Array => new Uint8Array(createHash('sha256').update(`device-v1:${label}`).digest());

// A JubJub scalar in [1, r_J) from fixed bytes; a k1 key is the bytes as they are.
const v1Secret = (label: string): bigint => (littleEndian(fixed(label)) % (JUBJUB_ORDER - 1n)) + 1n;

const vectorFor = (arm: DeviceKey['arm']) => {
  const readSecret = fixed(`${arm} read secret`);
  const readKey = x25519PublicOf(readSecret);
  const sk = arm === 'v1' ? v1Secret('v1 device secret') : fixed('k1 device secret');
  const key: DeviceKey = arm === 'v1' ? { arm, pk: v1PublicKey(sk as bigint) } : { arm, pk: k1PublicKey(sk as Uint8Array), envelope: 0 };
  const attestation = attestReadKey(sk, key, readKey);
  const signer =
    attestation.signature.arm === 'v1'
      ? { arm: 'v1' as const, pk: key.pk, sigR: attestation.signature.sigR, grindNonce: attestation.signature.grindNonce }
      : { arm: 'k1' as const, pk: key.pk };
  const preimage = readKeyAttestationPreimage(signer, readKey);
  return {
    arm,
    deviceSecret: typeof sk === 'bigint' ? sk.toString() : hexOf(sk),
    pk: { x: key.pk.x.toString(), y: key.pk.y.toString() },
    ...(key.arm === 'k1' ? { envelope: key.envelope } : {}),
    readSecret: hexOf(readSecret),
    readKey: hexOf(readKey),
    preimage: hexOf(preimage),
    digest: hexOf(sha256(preimage)),
    attestation: hexOf(readKeyAttestationBytes(attestation)),
    deviceCode: deviceCodeOf(key, readKey),
    joinCode: joinCodeOf(attestation),
  };
};

export const deviceVectors = () => ({
  description: "An owner device's attestation of its read key and its codes, made by scripts/deviceVectors.ts from fixed keys; the signatures are hedged, so these are kept, not regenerated",
  tags: { v1: 'kuiralabs:owner:device-read-key:v1', k1: 'kuiralabs:owner:device-read-key:k1:v1' },
  devices: [vectorFor('v1'), vectorFor('k1')],
});

if (import.meta.main) {
  const json = `${JSON.stringify(deviceVectors(), undefined, 2)}\n`;
  if (!process.argv.includes('--write')) process.stdout.write(json);
  else if (existsSync(DEVICE_VECTORS_PATH)) throw new Error('device-v1.json is kept: its signatures are not regenerated');
  else writeFileSync(DEVICE_VECTORS_PATH, json);
}
