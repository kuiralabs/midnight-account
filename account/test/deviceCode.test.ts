// A device's code, the one line a person carries from one owner app to
// another: the five fields mn has always printed (arm, the key's coordinates
// big-endian, the read key), and, on the code a new device shows to be added,
// its signature of its read key. It reads back as the same device; the
// signature, drawn fresh each time, is left out of the code kept and compared.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type DeviceKey } from '../src/account/recipes.ts';
import { k1PublicKey, k1SecretKey } from '../src/crypto/k1.ts';
import { v1PublicKey, v1SecretKey } from '../src/crypto/v1.ts';
import { x25519KeyPair } from '../src/crypto/x25519.ts';
import { deviceCodeOf, identityCodeOf, joinCodeOf, parseDeviceCode } from '../src/grants/deviceCode.ts';
import { attestReadKey, verifyReadKeyAttestation } from '../src/grants/deviceReadKey.ts';

const v1Sk = v1SecretKey();
const k1Sk = k1SecretKey();
const keys: readonly [bigint | Uint8Array, DeviceKey][] = [
  [v1Sk, { arm: 'v1', pk: v1PublicKey(v1Sk) }],
  [k1Sk, { arm: 'k1', pk: k1PublicKey(k1Sk), envelope: 0 }],
];
const readKey = x25519KeyPair().public;

describe('a device code', () => {
  it("is mn's five fields, the coordinates as big-endian hex", () => {
    for (const [, key] of keys) {
      const code = deviceCodeOf(key, readKey);
      const x = key.pk.x.toString(16).padStart(64, '0');
      const y = key.pk.y.toString(16).padStart(64, '0');
      assert.equal(code, `mn-device:${key.arm}:${x}:${y}:${Buffer.from(readKey).toString('hex')}`);
      assert.deepEqual(parseDeviceCode(code), { key, readKey });
    }
  });

  it("shown to be added, carries the device's signature of its read key, which verifies", () => {
    for (const [sk, key] of keys) {
      const attestation = attestReadKey(sk, key, readKey);
      const parsed = parseDeviceCode(joinCodeOf(attestation));
      assert.ok(parsed?.attestation !== undefined);
      assert.deepEqual(parsed.attestation, attestation);
      assert.equal(verifyReadKeyAttestation(parsed.attestation), true);
    }
  });

  it('is kept and compared without its signature', () => {
    const [sk, key] = keys[0] ?? assert.fail();
    const first = joinCodeOf(attestReadKey(sk, key, readKey));
    const second = joinCodeOf(attestReadKey(sk, key, readKey));
    assert.notEqual(first, second, 'a signature is drawn fresh');
    assert.equal(identityCodeOf(first), deviceCodeOf(key, readKey));
    assert.equal(identityCodeOf(second), identityCodeOf(first));
  });

  it('is refused when it is not one, or its signature is cut or padded', () => {
    const [sk, key] = keys[0] ?? assert.fail();
    const joinCode = joinCodeOf(attestReadKey(sk, key, readKey));
    for (const code of ['', 'mn-device:v1:00', `mn-device:x9:${'0'.repeat(64)}:${'0'.repeat(64)}:${'0'.repeat(64)}`, joinCode.slice(0, -2), `${joinCode}00`, `${joinCode}0`]) {
      assert.equal(parseDeviceCode(code), undefined, code);
    }
  });
});
