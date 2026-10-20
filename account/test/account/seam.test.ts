// The device seam's bindings (MIP-0013 section 9 and its Testing items 3 to
// 5), the merge of two device chains the review found, and the coin-color
// rule of the shielded device circuits.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';
import type { DeviceCall, HeldCoin } from '../../src/index.ts';
import { pureCircuits } from '../../contract/managed/Account/contract/index.js';
import { Account, V1_MISMATCH } from './AccountSimulator.ts';
import { JubjubDevice, K256Device } from './devices.ts';
import { ALICE, BOB, COLOR, NIGHT, withdrawal } from './fixtures.ts';
import { toRuntimePoint } from './runtime.ts';

describe('AUTH-5: two chains of one key cannot merge', () => {
  it('refuses the call that would merge them, so the last device cannot be removed', async () => {
    const account = await Account.active();
    const device = account.bootDevice;
    // The device re-adds its own key, against MIP-0013 S11: its current entry
    // was consumed by this very call, so the re-added entry at counter 0 is new.
    await account.asDevice(device, { circuit: 'add_device', newPk: device.pk }, (auth) =>
      account.circuits.add_device_with_jubjub(toRuntimePoint(device.pk), ...auth),
    );
    assert.equal((await account.state()).device_count, 2n);

    // Acting on the second chain at counter 0 would roll onto counter 1, which
    // the first chain already holds.
    const second = new JubjubDevice(device.sk);
    const newKey = new Uint8Array(32).fill(1);
    await assert.rejects(
      account.asDevice(second, { circuit: 'rotate_enc_key', newKey }, (auth) => account.circuits.rotate_enc_key_with_jubjub(newKey, ...auth)),
      /device entry already present/,
    );
    const state = await account.state();
    assert.equal(state.device_count, 2n);
    assert.equal(state.devices.size(), 2n, 'the set still holds one entry per counted chain');
  });
});

describe('the device seam binds the account, the circuit and the executed call', () => {
  let account: Account;

  beforeEach(async () => {
    account = await Account.active();
    await account.circuits.deposit_unshielded(NIGHT, 500n);
  });

  it('a signature for one account does not authorise the same key on another (Testing item 3)', async () => {
    const other = await Account.bornOn(new JubjubDevice(account.bootDevice.sk));
    await other.activate();
    await other.circuits.deposit_unshielded(NIGHT, 500n);
    const auth = await account.authorise(account.bootDevice, withdrawal(100n));
    await assert.rejects(other.circuits.withdraw_unshielded_with_jubjub(NIGHT, 100n, ALICE, ...auth), V1_MISMATCH);
  });

  it('a signature for one circuit does not authorise another with the same arguments (Testing item 4)', async () => {
    const value = new Uint8Array(32).fill(2);
    const auth = await account.authorise(account.bootDevice, { circuit: 'rotate_enc_key', newKey: value });
    await assert.rejects(account.circuits.remove_device_with_jubjub(value, ...auth), V1_MISMATCH);
  });

  it('a deposit between signing and submission leaves the signature valid (AUTH-8, Testing item 5)', async () => {
    const auth = await account.authorise(account.bootDevice, withdrawal(100n));
    await account.circuits.deposit_unshielded(NIGHT, 1n);
    await account.circuits.withdraw_unshielded_with_jubjub(NIGHT, 100n, ALICE, ...auth);
    assert.equal((await account.state()).unshielded_balances.lookup(NIGHT), 401n);
  });

  it('a coin of another color than the one signed is not spent', async () => {
    const other = new Uint8Array(32).fill(0x44);
    const coin: HeldCoin = { nonce: new Uint8Array(randomBytes(32)), color: other, value: 4000n, mtIndex: 1n };
    // The store answers a request for COLOR with a coin of another color.
    await account.sim.updatePrivateState((prev) => ({
      coins: { ...prev.coins, [Buffer.from(COLOR).toString('hex')]: { nonce: coin.nonce, color: coin.color, value: coin.value, mt_index: coin.mtIndex } },
    }));
    const call: DeviceCall = { circuit: 'withdraw_shielded', recipient: BOB.bytes, color: COLOR, amount: 1000n, coin };
    await assert.rejects(
      account.asDevice(account.bootDevice, call, (auth) => account.circuits.withdraw_shielded_with_jubjub(BOB, COLOR, 1000n, ...auth)),
      /coin of another color/,
    );
  });
});

describe('the k1 seam', () => {
  let account: Account<K256Device>;

  beforeEach(async () => {
    account = await Account.bornOn(new K256Device());
    await account.activate();
  });

  it('refuses an identity-flagged key carrying the registered key’s coordinates', async () => {
    await account.circuits.deposit_unshielded(NIGHT, 10n);
    const [pk, envelope, counter, sig] = await account.authorise(account.bootDevice, withdrawal(10n));
    await assert.rejects(
      account.circuits.withdraw_unshielded_with_k256(NIGHT, 10n, ALICE, { x: pk.x, y: pk.y, identity: true }, envelope, counter, sig),
      /point at infinity/,
    );
  });

  it('AUTH-10 on k1: a signature over one coin does not spend another the store is changed to', async () => {
    const coin: HeldCoin = { nonce: new Uint8Array(randomBytes(32)), color: COLOR, value: 4000n, mtIndex: 3n };
    await account.holdCoin(coin);
    const auth = await account.authorise(account.bootDevice, { circuit: 'withdraw_shielded', recipient: BOB.bytes, color: COLOR, amount: 1000n, coin });
    await account.holdCoin({ ...coin, mtIndex: 4n });
    await assert.rejects(account.circuits.withdraw_shielded_with_k256(BOB, COLOR, 1000n, ...auth), /invalid signature/);
  });
});

describe('envelope_digest', () => {
  it('refuses an envelope that is not filed', () => {
    assert.throws(() => pureCircuits.envelope_digest(2n, new Uint8Array(32)), /envelope is not filed/);
  });
});
