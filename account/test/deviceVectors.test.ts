// The kept device vectors (test/fixtures/device-v1.json), which Kuira's ports
// check themselves against: each device's keys follow from its secrets, its
// attestation verifies and reads back, its preimage and digest are the ones
// the attestation's own announcement and grinding nonce give, and its codes
// read back to the same device and attestation.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  type DeviceKey,
  deviceCodeOf,
  fromHex,
  hexOf,
  identityCodeOf,
  k1PublicKey,
  parseDeviceCode,
  readKeyAttestationBytes,
  readKeyAttestationFrom,
  readKeyAttestationPreimage,
  sha256,
  v1PublicKey,
  verifyReadKeyAttestation,
  x25519PublicOf,
} from '../src/index.ts';
import { DEVICE_VECTORS_PATH } from '../scripts/deviceVectors.ts';

type Vector = {
  readonly arm: DeviceKey['arm'];
  readonly deviceSecret: string;
  readonly pk: { readonly x: string; readonly y: string };
  readonly envelope?: 0 | 1;
  readonly readSecret: string;
  readonly readKey: string;
  readonly preimage: string;
  readonly digest: string;
  readonly attestation: string;
  readonly deviceCode: string;
  readonly joinCode: string;
};
const bytes = (hex: string): Uint8Array => fromHex(hex, hex.length / 2);
const { devices } = JSON.parse(readFileSync(DEVICE_VECTORS_PATH, 'utf8')) as { readonly devices: readonly Vector[] };

describe('the kept device vectors', () => {
  it('cover both arms', () => {
    assert.deepEqual(devices.map((device) => device.arm), ['v1', 'k1']);
  });

  for (const vector of devices) {
    describe(`on ${vector.arm}`, () => {
      const pk = vector.arm === 'v1' ? v1PublicKey(BigInt(vector.deviceSecret)) : k1PublicKey(bytes(vector.deviceSecret));
      const key: DeviceKey = vector.arm === 'v1' ? { arm: 'v1', pk } : { arm: 'k1', pk, envelope: vector.envelope ?? 0 };
      const attestation = readKeyAttestationFrom(bytes(vector.attestation));

      it('give the device key and read key their secrets give', () => {
        assert.deepEqual({ x: pk.x.toString(), y: pk.y.toString() }, vector.pk);
        assert.equal(hexOf(x25519PublicOf(bytes(vector.readSecret))), vector.readKey);
      });

      it('give an attestation that reads back and verifies, for this key and read key', () => {
        assert.ok(attestation !== undefined);
        assert.deepEqual(attestation.key, key);
        assert.equal(hexOf(attestation.readKey), vector.readKey);
        assert.equal(verifyReadKeyAttestation(attestation), true);
        assert.equal(hexOf(readKeyAttestationBytes(attestation)), vector.attestation);
      });

      it('give the preimage and digest the attestation signs', () => {
        assert.ok(attestation !== undefined);
        const signer =
          attestation.signature.arm === 'v1' ? { arm: 'v1' as const, pk, sigR: attestation.signature.sigR, grindNonce: attestation.signature.grindNonce } : { arm: 'k1' as const, pk };
        const preimage = readKeyAttestationPreimage(signer, bytes(vector.readKey));
        assert.equal(hexOf(preimage), vector.preimage);
        assert.equal(hexOf(sha256(preimage)), vector.digest);
      });

      it('give codes that read back to this device and its attestation', () => {
        assert.equal(deviceCodeOf(key, bytes(vector.readKey)), vector.deviceCode);
        assert.equal(identityCodeOf(vector.joinCode), vector.deviceCode);
        assert.deepEqual(parseDeviceCode(vector.joinCode)?.attestation, attestation);
      });
    });
  }
});
