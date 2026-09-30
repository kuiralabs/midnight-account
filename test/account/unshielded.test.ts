// MIP-0012 section 5 (unshielded custody) behind MIP-0013 section 4 (the
// device seam), on the JubJub device arm.

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { type DeviceCall, JUBJUB_ORDER } from '../../src/grants/index.ts';
import { Account, type V1Authorisation, V1_MISMATCH } from './AccountSimulator.ts';

const NIGHT = new Uint8Array(32);
const ALICE = { bytes: new Uint8Array(32).fill(0xa1) };

const withdrawal = (amount: bigint): DeviceCall => ({ circuit: 'withdraw_unshielded', color: NIGHT, amount, recipient: ALICE.bytes });

describe('unshielded custody on the JubJub device arm', () => {
  let account: Account;

  beforeEach(async () => {
    account = await Account.deploy();
    await account.activate();
  });

  it('a deposit credits the mirror and advances round, not auth_nonce', async () => {
    await account.circuits.deposit_unshielded(NIGHT, 500n);
    const state = await account.state();
    assert.equal(state.unshielded_balances.lookup(NIGHT), 500n);
    assert.equal(state.round, 2n);
    assert.equal(state.auth_nonce, 0n);
  });

  describe('after a deposit of 500', () => {
    beforeEach(async () => {
      await account.circuits.deposit_unshielded(NIGHT, 500n);
    });

    it('a device-signed withdrawal debits the mirror and advances auth_nonce and round', async () => {
      const device = account.bootDevice;
      await account.asDevice(device, withdrawal(200n), (auth) => account.circuits.withdraw_unshielded_with_jubjub(NIGHT, 200n, ALICE, ...auth));
      const state = await account.state();
      assert.equal(state.unshielded_balances.lookup(NIGHT), 300n);
      assert.equal(state.auth_nonce, 1n);
      assert.equal(state.round, 3n);
      assert.ok(state.devices.member(await account.deviceEntry(device, 1n)), 'the successor entry is recorded');
      assert.ok(!state.devices.member(await account.deviceEntry(device, 0n)), 'the consumed entry is gone');
    });

    it('never debits below zero', async () => {
      await assert.rejects(
        account.asDevice(account.bootDevice, withdrawal(501n), (auth) => account.circuits.withdraw_unshielded_with_jubjub(NIGHT, 501n, ALICE, ...auth)),
        /insufficient balance/,
      );
    });

    describe('the seam refuses, and changes nothing', () => {
      let before: { round: bigint; authNonce: bigint; balance: bigint };

      beforeEach(async () => {
        const state = await account.state();
        before = { round: state.round, authNonce: state.auth_nonce, balance: state.unshielded_balances.lookup(NIGHT) };
      });

      const unchanged = async (): Promise<void> => {
        const state = await account.state();
        assert.deepEqual({ round: state.round, authNonce: state.auth_nonce, balance: state.unshielded_balances.lookup(NIGHT) }, before);
      };

      it('a signature over a different amount', async () => {
        const auth = await account.authorise(account.bootDevice, withdrawal(100n));
        await assert.rejects(account.circuits.withdraw_unshielded_with_jubjub(NIGHT, 200n, ALICE, ...auth), V1_MISMATCH);
        await unchanged();
      });

      it('a response that is not the signer’s', async () => {
        const [pk, counter, sigR, sigS, grind] = await account.authorise(account.bootDevice, withdrawal(100n));
        const forged: V1Authorisation = [pk, counter, sigR, (sigS + 1n) % JUBJUB_ORDER, grind];
        await assert.rejects(account.circuits.withdraw_unshielded_with_jubjub(NIGHT, 100n, ALICE, ...forged), V1_MISMATCH);
        await unchanged();
      });

      it('a wrong use counter, as an unregistered key would', async () => {
        const [pk, , sigR, sigS, grind] = await account.authorise(account.bootDevice, withdrawal(100n));
        await assert.rejects(account.circuits.withdraw_unshielded_with_jubjub(NIGHT, 100n, ALICE, pk, 5n, sigR, sigS, grind), /unknown device/);
        await unchanged();
      });

      it('the same authorisation a second time', async () => {
        const auth = await account.authorise(account.bootDevice, withdrawal(100n));
        await account.circuits.withdraw_unshielded_with_jubjub(NIGHT, 100n, ALICE, ...auth);
        const state = await account.state();
        before = { round: state.round, authNonce: state.auth_nonce, balance: state.unshielded_balances.lookup(NIGHT) };
        await assert.rejects(account.circuits.withdraw_unshielded_with_jubjub(NIGHT, 100n, ALICE, ...auth), /unknown device/);
        await unchanged();
      });
    });
  });
});
