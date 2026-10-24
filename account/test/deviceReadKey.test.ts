// An owner device's read key, attested by its device key and carried in the
// owner-device mailbox: the attestation verifies only for the key and read key
// it was made for, on either arm; a device takes another's read key only when
// that device signed it and is live on the account, so a forged message, or
// one from a removed device, is noise.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type DeviceKey } from '../src/account/recipes.ts';
import { k1PublicKey, k1SecretKey } from '../src/crypto/k1.ts';
import { v1PublicKey, v1SecretKey } from '../src/crypto/v1.ts';
import { x25519KeyPair } from '../src/crypto/x25519.ts';
import { READ_KEY_ATTESTATION_BYTES, attestReadKey, readKeyAttestationBytes, readKeyAttestationFrom, verifyReadKeyAttestation } from '../src/grants/deviceReadKey.ts';
import { deviceReadKeysFrom, openOwnerMessages, sealOwnerDevice, sealOwnerSecret } from '../src/grants/ownerMailbox.ts';

const ACCOUNT = new Uint8Array(32).fill(0xab);
const v1Sk = v1SecretKey();
const v1Key: DeviceKey = { arm: 'v1', pk: v1PublicKey(v1Sk) };
const k1Sk = k1SecretKey();
const k1Key: DeviceKey = { arm: 'k1', pk: k1PublicKey(k1Sk), envelope: 0 };
const readKey = x25519KeyPair().public;
const reader = x25519KeyPair();
const sameKey = (a: DeviceKey, b: DeviceKey): boolean => a.arm === b.arm && a.pk.x === b.pk.x && a.pk.y === b.pk.y;

describe("a device's attestation of its read key", () => {
  it('verifies for the device key and read key it was made for, on both arms', () => {
    assert.equal(verifyReadKeyAttestation(attestReadKey(v1Sk, v1Key, readKey)), true);
    assert.equal(verifyReadKeyAttestation(attestReadKey(k1Sk, k1Key, readKey)), true);
  });

  it('is refused for another read key, another device key, or another envelope', () => {
    for (const [sk, key] of [[v1Sk, v1Key], [k1Sk, k1Key]] as const) {
      const attestation = attestReadKey(sk, key, readKey);
      assert.equal(verifyReadKeyAttestation({ ...attestation, readKey: x25519KeyPair().public }), false);
      const otherKey: DeviceKey = key.arm === 'v1' ? { arm: 'v1', pk: v1PublicKey(v1SecretKey()) } : { arm: 'k1', pk: k1PublicKey(k1SecretKey()), envelope: 0 };
      assert.equal(verifyReadKeyAttestation({ ...attestation, key: otherKey }), false);
    }
    assert.equal(verifyReadKeyAttestation({ ...attestReadKey(k1Sk, k1Key, readKey), key: { ...k1Key, envelope: 1 } }), false);
  });

  it('round-trips through its byte form, at the length its arm sets', () => {
    for (const attestation of [attestReadKey(v1Sk, v1Key, readKey), attestReadKey(k1Sk, k1Key, readKey)]) {
      const bytes = readKeyAttestationBytes(attestation);
      assert.equal(bytes.length, READ_KEY_ATTESTATION_BYTES[attestation.key.arm]);
      assert.deepEqual(readKeyAttestationFrom(bytes), attestation);
    }
  });

  it('is not read from bytes of another length, an unknown arm, or a JubJub key with an envelope', () => {
    const bytes = readKeyAttestationBytes(attestReadKey(v1Sk, v1Key, readKey));
    assert.equal(readKeyAttestationFrom(bytes.subarray(1)), undefined);
    assert.equal(readKeyAttestationFrom(Uint8Array.of(...bytes, 0)), undefined);
    assert.equal(readKeyAttestationFrom(Uint8Array.of(9, ...bytes.subarray(1))), undefined);
    assert.equal(readKeyAttestationFrom(Uint8Array.of(0, 1, ...bytes.subarray(2))), undefined);
  });

  it('is made only with a key of its arm', () => {
    assert.throws(() => attestReadKey(k1Sk, v1Key, readKey), /JubJub scalar/);
    assert.throws(() => attestReadKey(v1Sk, k1Key, readKey), /32 bytes/);
  });
});

describe("a device's read key in the owner-device mailbox", () => {
  const entriesFor = (...attestations: ReturnType<typeof attestReadKey>[]): Uint8Array[] => attestations.flatMap((attestation) => sealOwnerDevice(reader.public, ACCOUNT, attestation));

  it('opens to the attestation sealed, on either arm, in two entries', () => {
    for (const attestation of [attestReadKey(v1Sk, v1Key, readKey), attestReadKey(k1Sk, k1Key, readKey)]) {
      const entries = sealOwnerDevice(reader.public, ACCOUNT, attestation);
      assert.equal(entries.length, 2);
      assert.deepEqual(openOwnerMessages(reader.secret, ACCOUNT, entries), [{ kind: 'device', attestation }]);
    }
  });

  it('is taken when signed by its device and that device is live, the newest per device', () => {
    const older = attestReadKey(v1Sk, v1Key, x25519KeyPair().public);
    const newer = attestReadKey(v1Sk, v1Key, readKey);
    const k1 = attestReadKey(k1Sk, k1Key, readKey);
    const taken = deviceReadKeysFrom(reader.secret, ACCOUNT, entriesFor(older, newer, k1), () => true);
    assert.deepEqual(taken, [newer, k1]);
  });

  it('is passed by when its device is not live on the account, as after a removal', () => {
    const attestation = attestReadKey(v1Sk, v1Key, readKey);
    assert.deepEqual(deviceReadKeysFrom(reader.secret, ACCOUNT, entriesFor(attestation), (key) => !sameKey(key, v1Key)), []);
  });

  it('is passed by when another key signed it: a depositor cannot name a read key of its own', () => {
    const forged = { ...attestReadKey(v1SecretKey(), v1Key, readKey), key: v1Key };
    assert.deepEqual(deviceReadKeysFrom(reader.secret, ACCOUNT, entriesFor(forged), () => true), []);
  });

  it('is not taken for a secret, and a secret is not taken for one', () => {
    const entries = [...sealOwnerSecret(reader.public, ACCOUNT, new Uint8Array(32).fill(5)), ...entriesFor(attestReadKey(v1Sk, v1Key, readKey))];
    assert.deepEqual(
      openOwnerMessages(reader.secret, ACCOUNT, entries).map((message) => message.kind),
      ['secret', 'device'],
    );
  });
});
