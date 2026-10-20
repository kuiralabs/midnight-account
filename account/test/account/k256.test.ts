// The k1 device arm (signature-schemes draft section 4): an account born on
// a software secp256k1 key, the device seam in ECDSA, and coexistence with the
// JubJub arm (schemes draft 1.3).

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { type HeldCoin, deviceChallengePreimage, envelopeDigest, pointCoordinates, sha256, signK1Digest } from '../../src/index.ts';
import { Account } from './AccountSimulator.ts';
import { JubjubDevice, K256Device } from './devices.ts';
import { ALICE, BOB, COLOR, NIGHT, inboxEntry, withdrawal } from './fixtures.ts';
import { toRuntimePoint } from './runtime.ts';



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
      account.circuits.activate_initial_device_with_k256(new Uint8Array(32), new Uint8Array(32), 0n, account.bootSalt),
      /point at infinity/,
    );
    assert.equal((await account.state()).device_count, 0n);
  });

  it('refuses to activate the committed key under an envelope its commitment does not bind, or one not filed', async () => {
    const [x, y] = pointCoordinates(cli.pk);
    await assert.rejects(account.circuits.activate_initial_device_with_k256(x, y, 1n, account.bootSalt), /not the committed key/);
    await assert.rejects(account.circuits.activate_initial_device_with_k256(x, y, 2n, account.bootSalt), /envelope is not filed/);
    assert.equal((await account.state()).device_count, 0n);
  });

  describe('once active, with 500 deposited', () => {
    beforeEach(async () => {
      await account.activate();
      await account.circuits.deposit_unshielded(NIGHT, 500n);
    });

    it('a k1-signed withdrawal debits the mirror and rolls the k1 entry', async () => {
      await account.asDevice(cli, withdrawal(200n), (auth) => account.circuits.withdraw_unshielded_with_k256(NIGHT, 200n, ALICE, ...auth));
      const state = await account.state();
      assert.equal(state.unshielded_balances.lookup(NIGHT), 300n);
      assert.equal(state.auth_nonce, 1n);
      assert.ok(state.devices.member(await account.deviceEntry(cli, 1n)));
    });

    it('accepts the high-S form of the same signature', async () => {
      const [pk, envelope, counter, { r, s }] = await account.authorise(cli, withdrawal(200n));
      await account.circuits.withdraw_unshielded_with_k256(NIGHT, 200n, ALICE, pk, envelope, counter, { r, s: secp256k1.Point.CURVE().n - s });
      assert.equal((await account.state()).unshielded_balances.lookup(NIGHT), 300n);
    });

    it('refuses a signature over a different amount', async () => {
      const auth = await account.authorise(cli, withdrawal(100n));
      await assert.rejects(account.circuits.withdraw_unshielded_with_k256(NIGHT, 200n, ALICE, ...auth), /invalid signature/);
    });

    it('refuses a signature over the raw challenge: k1 verifies only its envelope\'s digest (MIP-0030 section 2)', async () => {
      const [pk, envelope, counter] = await account.authorise(cli, withdrawal(200n));
      const { auth_nonce } = await account.state();
      const h = sha256(deviceChallengePreimage(account.self, { arm: 'k1', pk: cli.pk }, withdrawal(200n), auth_nonce));
      await assert.rejects(
        account.circuits.withdraw_unshielded_with_k256(NIGHT, 200n, ALICE, pk, envelope, counter, signK1Digest(cli.sk, h)),
        /invalid signature/,
      );
    });

    it('refuses a signature under the other envelope: the key holds no entry in it', async () => {
      const [pk, , counter] = await account.authorise(cli, withdrawal(200n));
      const { auth_nonce } = await account.state();
      const h = sha256(deviceChallengePreimage(account.self, { arm: 'k1', pk: cli.pk }, withdrawal(200n), auth_nonce));
      await assert.rejects(
        account.circuits.withdraw_unshielded_with_k256(NIGHT, 200n, ALICE, pk, 1n, counter, signK1Digest(cli.sk, envelopeDigest(1, h))),
        /unknown device/,
      );
    });

    it('refuses the same authorisation a second time', async () => {
      const auth = await account.authorise(cli, withdrawal(100n));
      await account.circuits.withdraw_unshielded_with_k256(NIGHT, 100n, ALICE, ...auth);
      await assert.rejects(account.circuits.withdraw_unshielded_with_k256(NIGHT, 100n, ALICE, ...auth), /unknown device/);
    });

    it('refuses the identity point as the signing key', async () => {
      const [, envelope, counter, sig] = await account.authorise(cli, withdrawal(100n));
      await assert.rejects(
        account.circuits.withdraw_unshielded_with_k256(NIGHT, 100n, ALICE, { x: 0n, y: 0n, identity: true }, envelope, counter, sig),
        /point at infinity/,
      );
    });
  });

  describe('coexistence with the JubJub arm', () => {
    let phone: JubjubDevice;

    beforeEach(async () => {
      await account.activate();
      phone = new JubjubDevice();
      await account.asDevice(cli, { circuit: 'add_device', newPk: phone.pk }, (auth) => account.circuits.add_device_with_k256(toRuntimePoint(phone.pk), ...auth));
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
      await assert.rejects(account.authorise(cli, withdrawal(1n)).then((auth) => account.circuits.withdraw_unshielded_with_k256(NIGHT, 1n, ALICE, ...auth)), /unknown device/);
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
      const change = await account.asDevice(cli, { circuit: 'withdraw_shielded', recipient: BOB.bytes, color: COLOR, amount: 1000n, coin }, (auth) =>
        account.circuits.withdraw_shielded_with_k256(BOB, COLOR, 1000n, ...auth),
      );
      assert.equal(change.value.value, 3000n);
    });

    it('rotates enc_key and appends to the inbox', async () => {
      const newKey = new Uint8Array(32).fill(5);
      const entry = inboxEntry(6);
      await account.asDevice(cli, { circuit: 'rotate_enc_key', newKey }, (auth) => account.circuits.rotate_enc_key_with_k256(newKey, ...auth));
      await account.asDevice(cli, { circuit: 'append_inbox', entry }, (auth) => account.circuits.append_inbox_with_k256(entry, ...auth));
      const state = await account.state();
      assert.deepEqual(state.enc_key, newKey);
      assert.deepEqual(state.inbox.lookup(0n), entry);
    });
  });
});

describe('an account born on a k1 key that signs in envelope 1, the connector\'s signData form', () => {
  it('activates with that envelope, withdraws under it, and refuses the key\'s envelope-0 signature', async () => {
    const wallet = new K256Device(undefined, 1);
    const account = await Account.bornOn(wallet);
    await account.activate();
    assert.ok((await account.state()).devices.member(await account.deviceEntry(wallet, 0n, 0n)));
    await account.circuits.deposit_unshielded(NIGHT, 500n);
    const [pk, envelope, counter] = await account.authorise(wallet, withdrawal(200n));
    const { auth_nonce } = await account.state();
    const h = sha256(deviceChallengePreimage(account.self, { arm: 'k1', pk: wallet.pk }, withdrawal(200n), auth_nonce));
    await assert.rejects(
      account.circuits.withdraw_unshielded_with_k256(NIGHT, 200n, ALICE, pk, envelope, counter, signK1Digest(wallet.sk, envelopeDigest(0, h))),
      /invalid signature/,
    );
    await account.asDevice(wallet, withdrawal(200n), (auth) => account.circuits.withdraw_unshielded_with_k256(NIGHT, 200n, ALICE, ...auth));
    assert.equal((await account.state()).unshielded_balances.lookup(NIGHT), 300n);
  });
});
