// The compiled contract's exported derivations against the TypeScript
// recipes, on random inputs: every device challenge of both device arms, the
// device entries and the boot commitments. The recipes are the ones Passport's
// vectors pin (test/vectors.test.ts), so a match here is a three-way one.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  type DeviceCall,
  ENVELOPES,
  type HeldCoin,
  bootCommitmentPreimage,
  deviceChallengePreimage,
  deviceEntryPreimage,
  hexOf,
  k1PublicKey,
  k1SecretKey,
  pointCoordinates,
  sha256,
  v1PublicKey,
  v1SecretKey,
} from '../../src/index.ts';
import { pureCircuits } from '../../contract/managed/Account/contract/index.js';
import { toRuntimeCoin, toRuntimePoint } from './runtime.ts';

const bytes = (n: number): Uint8Array => new Uint8Array(randomBytes(n));
const uint = (bits: number): bigint => BigInt(`0x${hexOf(bytes(bits / 8))}`);

const self = bytes(32);
const pk = v1PublicKey(v1SecretKey());
const sigR = v1PublicKey(v1SecretKey());
const authNonce = uint(64);
const grindNonce = uint(64);
const coin: HeldCoin = { nonce: bytes(32), color: bytes(32), value: uint(128), mtIndex: uint(64) };
const signer = { arm: 'v1', pk, sigR, grindNonce } as const;
const address = { bytes: self };
const [rPk, rSigR] = [toRuntimePoint(pk), toRuntimePoint(sigR)];

const recipe = (call: DeviceCall): string => hexOf(sha256(deviceChallengePreimage(self, signer, call, authNonce)));

describe('compiled derivations equal the recipes (JubJub device arm)', () => {
  it('device entry', () => {
    const epoch = uint(32);
    const counter = uint(64);
    assert.equal(hexOf(pureCircuits.device_entry_with_jubjub(address, rPk, epoch, counter)), hexOf(sha256(deviceEntryPreimage(self, { arm: 'v1', pk }, epoch, counter))));
  });

  it('boot commitment', () => {
    const salt = bytes(32);
    assert.equal(hexOf(pureCircuits.boot_commitment_with_jubjub(salt, rPk)), hexOf(sha256(bootCommitmentPreimage({ arm: 'v1', pk }, salt))));
  });

  const [color, amount, entry, key, entry192] = [bytes(32), uint(128), bytes(32), bytes(32), bytes(192)];
  // A batch of three entries: the contract takes all four slots, the unused one zero.
  const batch = [bytes(192), bytes(192), bytes(192)];
  const batchSlots = [...batch, new Uint8Array(192)];
  const recipient = bytes(32);
  const newPk = v1PublicKey(v1SecretKey());

  const cases: readonly (readonly [string, () => Uint8Array, DeviceCall])[] = [
    [
      'withdraw_unshielded',
      () => pureCircuits.challenge_withdraw_unshielded_with_jubjub(address, rSigR, rPk, color, amount, { bytes: recipient }, authNonce, grindNonce),
      { circuit: 'withdraw_unshielded', color, amount, recipient },
    ],
    [
      'withdraw_shielded',
      () => pureCircuits.challenge_withdraw_shielded_with_jubjub(address, rSigR, rPk, { bytes: recipient }, color, amount, toRuntimeCoin(coin), authNonce, grindNonce),
      { circuit: 'withdraw_shielded', recipient, color, amount, coin },
    ],
    [
      'withdraw_shielded_to_contract',
      () =>
        pureCircuits.challenge_withdraw_shielded_to_contract_with_jubjub(address, rSigR, rPk, { bytes: recipient }, color, amount, toRuntimeCoin(coin), authNonce, grindNonce),
      { circuit: 'withdraw_shielded_to_contract', recipient, color, amount, coin },
    ],
    [
      'add_device',
      () => pureCircuits.challenge_add_device_with_jubjub(address, rSigR, rPk, toRuntimePoint(newPk), authNonce, grindNonce),
      { circuit: 'add_device', newPk },
    ],
    ['remove_device', () => pureCircuits.challenge_remove_device_with_jubjub(address, rSigR, rPk, entry, authNonce, grindNonce), { circuit: 'remove_device', entry }],
    ['rotate_enc_key', () => pureCircuits.challenge_rotate_enc_key_with_jubjub(address, rSigR, rPk, key, authNonce, grindNonce), { circuit: 'rotate_enc_key', newKey: key }],
    ['append_inbox', () => pureCircuits.challenge_append_inbox_with_jubjub(address, rSigR, rPk, entry192, authNonce, grindNonce), { circuit: 'append_inbox', entry: entry192 }],
    [
      'append_inbox_batch',
      () => pureCircuits.challenge_append_inbox_batch_with_jubjub(address, rSigR, rPk, batchSlots, BigInt(batch.length), authNonce, grindNonce),
      { circuit: 'append_inbox_batch', entries: batch },
    ],
  ];

  for (const [name, compiled, call] of cases) {
    it(`challenge_${name}_with_jubjub`, () => {
      assert.equal(hexOf(compiled()), recipe(call));
    });
  }
});

describe('compiled derivations equal the recipes (k1 device arm)', () => {
  const k1pk = k1PublicKey(k1SecretKey());
  const [x, y] = pointCoordinates(k1pk);
  const k1Recipe = (call: DeviceCall): string => hexOf(sha256(deviceChallengePreimage(self, { arm: 'k1', pk: k1pk }, call, authNonce)));

  for (const envelope of ENVELOPES) {
    it(`device entry, envelope ${envelope}`, () => {
      const epoch = uint(32);
      const counter = uint(64);
      assert.equal(
        hexOf(pureCircuits.device_entry_with_k256(address, x, y, BigInt(envelope), epoch, counter)),
        hexOf(sha256(deviceEntryPreimage(self, { arm: 'k1', pk: k1pk, envelope }, epoch, counter))),
      );
    });

    it(`boot commitment, envelope ${envelope}`, () => {
      const salt = bytes(32);
      assert.equal(hexOf(pureCircuits.boot_commitment_with_k256(salt, x, y, BigInt(envelope))), hexOf(sha256(bootCommitmentPreimage({ arm: 'k1', pk: k1pk, envelope }, salt))));
    });
  }

  const [color, amount, entry, key, entry192, recipient] = [bytes(32), uint(128), bytes(32), bytes(32), bytes(192), bytes(32)];
  // A batch of three entries: the contract takes all four slots, the unused one zero.
  const batch = [bytes(192), bytes(192), bytes(192)];
  const batchSlots = [...batch, new Uint8Array(192)];
  const newPk = v1PublicKey(v1SecretKey());

  const cases: readonly (readonly [string, () => Uint8Array, DeviceCall])[] = [
    [
      'withdraw_unshielded',
      () => pureCircuits.challenge_withdraw_unshielded_with_k256(address, x, y, color, amount, { bytes: recipient }, authNonce),
      { circuit: 'withdraw_unshielded', color, amount, recipient },
    ],
    [
      'withdraw_shielded',
      () => pureCircuits.challenge_withdraw_shielded_with_k256(address, x, y, { bytes: recipient }, color, amount, toRuntimeCoin(coin), authNonce),
      { circuit: 'withdraw_shielded', recipient, color, amount, coin },
    ],
    [
      'withdraw_shielded_to_contract',
      () => pureCircuits.challenge_withdraw_shielded_to_contract_with_k256(address, x, y, { bytes: recipient }, color, amount, toRuntimeCoin(coin), authNonce),
      { circuit: 'withdraw_shielded_to_contract', recipient, color, amount, coin },
    ],
    ['add_device', () => pureCircuits.challenge_add_device_with_k256(address, x, y, toRuntimePoint(newPk), authNonce), { circuit: 'add_device', newPk }],
    ['remove_device', () => pureCircuits.challenge_remove_device_with_k256(address, x, y, entry, authNonce), { circuit: 'remove_device', entry }],
    ['rotate_enc_key', () => pureCircuits.challenge_rotate_enc_key_with_k256(address, x, y, key, authNonce), { circuit: 'rotate_enc_key', newKey: key }],
    ['append_inbox', () => pureCircuits.challenge_append_inbox_with_k256(address, x, y, entry192, authNonce), { circuit: 'append_inbox', entry: entry192 }],
    [
      'append_inbox_batch',
      () => pureCircuits.challenge_append_inbox_batch_with_k256(address, x, y, batchSlots, BigInt(batch.length), authNonce),
      { circuit: 'append_inbox_batch', entries: batch },
    ],
  ];

  for (const [name, compiled, call] of cases) {
    it(`challenge_${name}_with_k256`, () => {
      assert.equal(hexOf(compiled()), k1Recipe(call));
    });
  }
});
