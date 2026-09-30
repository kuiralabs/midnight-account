// The k1 device arm (signature-schemes draft section 4): an account born on
// a software secp256k1 key, the device seam in ECDSA, and coexistence with the
// JubJub arm (schemes draft 1.3).

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { type DeviceCall, type HeldCoin, deviceChallengePreimage, envelopeDigest, sha256, signK1Digest } from '../../src/grants/index.ts';
import { Account, JubjubDevice, K256Device, toRuntimePoint } from './AccountSimulator.ts';

const NIGHT = new Uint8Array(32);
const COLOR = new Uint8Array(32).fill(0x33);
const ALICE = { bytes: new Uint8Array(32).fill(0xa1) };
const BOB = { bytes: new Uint8Array(32).fill(0xb0) };

const withdrawal = (amount: bigint): DeviceCall => ({ circuit: 'withdraw_unshielded', color: NIGHT, amount, recipient: ALICE.bytes });

describe('an account born on a k1 key', () => {
  let account: Account<K256Device>;
  let cli: K256Device;

  beforeEach(async () => {
    account = await Account.bornOn(new K256Device());
    cli = account.bootDevice;
  });

  it('activates with the committed key, as its k1 device entry at epoch 0, counter 0', async () => {
    await account.activate();
    const state = await account.state();
    assert.equal(state.device_count, 1n);
    assert.ok(state.devices.member(await account.deviceEntry(cli, 0n, 0n)));
  });

  it('refuses to activate the point at infinity, before the commitment is consulted', async () => {
    await assert.rejects(
      account.circuits.activate_initial_device_with_k256(new Uint8Array(32), new Uint8Array(32), account.bootSalt),
      /point at infinity/,
    );
    assert.equal((await account.state()).device_count, 0n);
  });

  describe('once active, with 500 deposited', () => {
    beforeEach(async () => {
      await account.activate();
      await account.circuits.deposit_unshielded(NIGHT, 500n);
    });

    it('a k1-signed withdrawal debits the mirror and rolls the k1 entry', async () => {
      await account.asK1Device(cli, withdrawal(200n), (auth) => account.circuits.withdraw_unshielded_with_k256(NIGHT, 200n, ALICE, ...auth));
      const state = await account.state();
      assert.equal(state.unshielded_balances.lookup(NIGHT), 300n);
      assert.equal(state.auth_nonce, 1n);
      assert.ok(state.devices.member(await account.deviceEntry(cli, 1n)));
    });

    it('accepts the high-S form of the same signature', async () => {
      const [pk, counter, { r, s }] = await account.authoriseK1(cli, withdrawal(200n));
      await account.circuits.withdraw_unshielded_with_k256(NIGHT, 200n, ALICE, pk, counter, { r, s: secp256k1.Point.CURVE().n - s });
      assert.equal((await account.state()).unshielded_balances.lookup(NIGHT), 300n);
    });

    it('refuses a signature over a different amount', async () => {
      const auth = await account.authoriseK1(cli, withdrawal(100n));
      await assert.rejects(account.circuits.withdraw_unshielded_with_k256(NIGHT, 200n, ALICE, ...auth), /invalid signature/);
    });

    it('refuses a signature over H(h): the device arm signs the challenge itself, unlike the grant arm', async () => {
      const [pk, counter] = await account.authoriseK1(cli, withdrawal(200n));
      const { auth_nonce } = await account.state();
      const h = sha256(deviceChallengePreimage(account.self, { arm: 'k1', pk: cli.pk }, withdrawal(200n), auth_nonce));
      await assert.rejects(
        account.circuits.withdraw_unshielded_with_k256(NIGHT, 200n, ALICE, pk, counter, signK1Digest(cli.sk, envelopeDigest(0, h))),
        /invalid signature/,
      );
    });

    it('refuses the same authorisation a second time', async () => {
      const auth = await account.authoriseK1(cli, withdrawal(100n));
      await account.circuits.withdraw_unshielded_with_k256(NIGHT, 100n, ALICE, ...auth);
      await assert.rejects(account.circuits.withdraw_unshielded_with_k256(NIGHT, 100n, ALICE, ...auth), /unknown device/);
    });

    it('refuses the identity point as the signing key', async () => {
      const [, counter, sig] = await account.authoriseK1(cli, withdrawal(100n));
      await assert.rejects(
        account.circuits.withdraw_unshielded_with_k256(NIGHT, 100n, ALICE, { x: 0n, y: 0n, identity: true }, counter, sig),
        /point at infinity/,
      );
    });
  });

  describe('coexistence with the JubJub arm', () => {
    let phone: JubjubDevice;

    beforeEach(async () => {
      await account.activate();
      phone = new JubjubDevice();
      await account.asK1Device(cli, { circuit: 'add_device', newPk: phone.pk }, (auth) => account.circuits.add_device_with_k256(toRuntimePoint(phone.pk), ...auth));
    });

    it('a k1 device enrols a JubJub device, which then authorises on its own arm', async () => {
      assert.equal((await account.state()).device_count, 2n);
      const newKey = new Uint8Array(32).fill(4);
      await account.asDevice(phone, { circuit: 'rotate_enc_key', newKey }, (auth) => account.circuits.rotate_enc_key_with_jubjub(newKey, ...auth));
      assert.deepEqual((await account.state()).enc_key, newKey);
    });

    it('the JubJub device retires the k1 entry, leaving the account on the active scheme', async () => {
      const entry = await account.deviceEntry(cli);
      await account.asDevice(phone, { circuit: 'remove_device', entry }, (auth) => account.circuits.remove_device_with_jubjub(entry, ...auth));
      const state = await account.state();
      assert.equal(state.device_count, 1n);
      await assert.rejects(account.authoriseK1(cli, withdrawal(1n)).then((auth) => account.circuits.withdraw_unshielded_with_k256(NIGHT, 1n, ALICE, ...auth)), /unknown device/);
    });

    it('the last device is the last device across arms', async () => {
      const entry = await account.deviceEntry(cli);
      await account.asDevice(phone, { circuit: 'remove_device', entry }, (auth) => account.circuits.remove_device_with_jubjub(entry, ...auth));
      const own = await account.deviceEntry(phone, phone.useCounter + 1n);
      await assert.rejects(
        account.asDevice(phone, { circuit: 'remove_device', entry: own }, (auth) => account.circuits.remove_device_with_jubjub(own, ...auth)),
        /last device/,
      );
    });
  });

  describe('the rest of the k1 roster', () => {
    beforeEach(async () => {
      await account.activate();
    });

    it('spends a held coin and returns the change', async () => {
      const coin: HeldCoin = { nonce: new Uint8Array(randomBytes(32)), color: COLOR, value: 4000n, mtIndex: 3n };
      await account.holdCoin(coin);
      const change = await account.asK1Device(cli, { circuit: 'withdraw_shielded', recipient: BOB.bytes, color: COLOR, amount: 1000n, coin }, (auth) =>
        account.circuits.withdraw_shielded_with_k256(BOB, COLOR, 1000n, ...auth),
      );
      assert.equal(change.value.value, 3000n);
    });

    it('rotates enc_key and appends to the inbox', async () => {
      const newKey = new Uint8Array(32).fill(5);
      const entry = new Uint8Array(192).fill(6);
      await account.asK1Device(cli, { circuit: 'rotate_enc_key', newKey }, (auth) => account.circuits.rotate_enc_key_with_k256(newKey, ...auth));
      await account.asK1Device(cli, { circuit: 'append_inbox', entry }, (auth) => account.circuits.append_inbox_with_k256(entry, ...auth));
      const state = await account.state();
      assert.deepEqual(state.enc_key, newKey);
      assert.deepEqual(state.inbox.lookup(0n), entry);
    });
  });
});
