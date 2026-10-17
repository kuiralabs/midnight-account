// MIP-0013 section 3: an account is deployed dormant under a boot commitment
// and activated by its first call, which installs exactly the committed key.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Account } from './AccountSimulator.ts';
import { JubjubDevice } from './devices.ts';
import { toRuntimePoint } from './runtime.ts';

describe('deploy and activation', () => {
  it('deploys dormant: spec_version 2, no devices, the boot commitment stored', async () => {
    const account = await Account.deploy();
    const state = await account.state();
    assert.equal(state.spec_version, 2n);
    assert.equal(state.device_count, 0n);
    assert.equal(state.auth_nonce, 0n);
    assert.equal(state.round, 0n);
    assert.notDeepEqual(state.boot_commitment, new Uint8Array(32));
  });

  it('activation installs the committed key at epoch 0, counter 0, and burns the commitment', async () => {
    const account = await Account.deploy();
    await account.activate();
    const state = await account.state();
    assert.equal(state.device_count, 1n);
    assert.deepEqual(state.boot_commitment, new Uint8Array(32));
    assert.ok(state.devices.member(await account.deviceEntry(account.bootDevice, 0n, 0n)));
    assert.equal(state.round, 1n, 'activation changes state, so it advances round');
    assert.equal(state.auth_nonce, 0n, 'activation is not seam-gated, so it leaves auth_nonce');
  });

  it('refuses a key other than the committed one', async () => {
    const account = await Account.deploy();
    await assert.rejects(
      account.circuits.activate_initial_device_with_jubjub(toRuntimePoint(new JubjubDevice().pk), account.bootSalt),
      /not the committed key/,
    );
    assert.equal((await account.state()).device_count, 0n);
  });

  it('activates once only', async () => {
    const account = await Account.deploy();
    await account.activate();
    await assert.rejects(account.activate(), /already activated/);
  });
});
