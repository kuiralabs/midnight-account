// MIP-0013 section 6 (device lifecycle), AUTH-2 (single use) and AUTH-5 (no
// lock-out), and S2 (new keys in the prime-order subgroup), on the JubJub arm.

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { FIELD_MODULUS, JUBJUB_IDENTITY, type Point, isOnJubjub } from '../../src/index.ts';
import { MIXED_ORDER_FOUR, MIXED_ORDER_TWO, ORDER_FOUR, ORDER_TWO, SQRT_MINUS_ONE } from '../curvePoints.ts';
import { Account, V1_MISMATCH } from './AccountSimulator.ts';
import { JubjubDevice } from './devices.ts';
import { ALICE, NIGHT, inboxEntry } from './fixtures.ts';
import { toRuntimePoint } from './runtime.ts';

const addDevice = (account: Account, by: JubjubDevice, newPk: Point) =>
  account.asDevice(by, { circuit: 'add_device', newPk }, (auth) => account.circuits.add_device_with_jubjub(toRuntimePoint(newPk), ...auth));

describe('device lifecycle on the JubJub arm', () => {
  let account: Account;
  let phone: JubjubDevice;

  beforeEach(async () => {
    account = await Account.active();
    phone = account.bootDevice;
  });

  it('adds a device at counter 0, which can then authorise on its own', async () => {
    const laptop = new JubjubDevice();
    await addDevice(account, phone, laptop.pk);
    const state = await account.state();
    assert.equal(state.device_count, 2n);
    assert.ok(state.devices.member(await account.deviceEntry(laptop, 0n)));

    await account.circuits.deposit_unshielded(NIGHT, 10n);
    await account.asDevice(laptop, { circuit: 'withdraw_unshielded', color: NIGHT, amount: 10n, recipient: ALICE.bytes }, (auth) =>
      account.circuits.withdraw_unshielded_with_jubjub(NIGHT, 10n, ALICE, ...auth),
    );
    assert.equal((await account.state()).unshielded_balances.lookup(NIGHT), 0n);
  });

  it('refuses to add a device whose entry is already present', async () => {
    const laptop = new JubjubDevice();
    await addDevice(account, phone, laptop.pk);
    await assert.rejects(addDevice(account, phone, laptop.pk), /device already present/);
  });

  describe('S2: a new key must lie in the prime-order subgroup', () => {
    it('refuses the identity', async () => {
      await assert.rejects(addDevice(account, phone, JUBJUB_IDENTITY), /device key is the identity/);
    });

    it('the small-order points below are points of the curve', () => {
      assert.ok(isOnJubjub(ORDER_TWO) && isOnJubjub(ORDER_FOUR));
      assert.equal((SQRT_MINUS_ONE ** 2n + 1n) % FIELD_MODULUS.v1, 0n);
    });

    // Measured on runtime 0.19.0: every one of these traps the runtime's own
    // curve arithmetic (`unreachable`) before the contract's assert runs, so
    // only the identity reaches it. As the grants draft section 3.3 says of
    // such keys, a suite can assert the abort and not its message.
    for (const [name, pk] of [
      ['a point of order two', ORDER_TWO],
      ['a point of order four', ORDER_FOUR],
      ['the generator plus the point of order two', MIXED_ORDER_TWO],
      ['the generator plus a point of order four', MIXED_ORDER_FOUR],
    ] as const) {
      it(`refuses ${name}`, async () => {
        await assert.rejects(addDevice(account, phone, pk));
        assert.equal((await account.state()).device_count, 1n);
      });
    }
  });

  it('removes a device by its current entry, which then authorises nothing', async () => {
    const laptop = new JubjubDevice();
    await addDevice(account, phone, laptop.pk);
    const entry = await account.deviceEntry(laptop);
    await account.asDevice(phone, { circuit: 'remove_device', entry }, (auth) => account.circuits.remove_device_with_jubjub(entry, ...auth));
    assert.equal((await account.state()).device_count, 1n);
    await assert.rejects(addDevice(account, laptop, new JubjubDevice().pk), /unknown device/);
  });

  it('AUTH-5: never removes the last device', async () => {
    const entry = await account.deviceEntry(phone, 1n);
    await assert.rejects(
      account.asDevice(phone, { circuit: 'remove_device', entry }, (auth) => account.circuits.remove_device_with_jubjub(entry, ...auth)),
      /last device/,
    );
  });

  it('AUTH-2: a signature made before another device’s call no longer verifies', async () => {
    const laptop = new JubjubDevice();
    await addDevice(account, phone, laptop.pk);
    const newKey = new Uint8Array(32).fill(7);
    const pending = await account.authorise(phone, { circuit: 'rotate_enc_key', newKey });
    await account.asDevice(laptop, { circuit: 'rotate_enc_key', newKey }, (auth) => account.circuits.rotate_enc_key_with_jubjub(newKey, ...auth));
    await assert.rejects(account.circuits.rotate_enc_key_with_jubjub(newKey, ...pending), V1_MISMATCH);
  });
});

describe('the encryption key and the inbox', () => {
  let account: Account;

  beforeEach(async () => {
    account = await Account.active();
  });

  it('rotate_enc_key is the one way to change enc_key', async () => {
    const newKey = new Uint8Array(32).fill(9);
    await account.asDevice(account.bootDevice, { circuit: 'rotate_enc_key', newKey }, (auth) =>
      account.circuits.rotate_enc_key_with_jubjub(newKey, ...auth),
    );
    assert.deepEqual((await account.state()).enc_key, newKey);
  });

  it('append_inbox appends one entry under a device signature', async () => {
    const entry = inboxEntry(1);
    await account.asDevice(account.bootDevice, { circuit: 'append_inbox', entry }, (auth) => account.circuits.append_inbox_with_jubjub(entry, ...auth));
    const state = await account.state();
    assert.equal(state.inbox_count, 1n);
    assert.deepEqual(state.inbox.lookup(0n), entry);
  });
});
