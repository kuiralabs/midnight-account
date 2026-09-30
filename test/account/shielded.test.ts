// MIP-0012 section 6 (stateless shielded custody) behind the JubJub device
// seam, and MIP-0013 AUTH-10: the challenge covers the coin the `held_coin`
// witness returns, so a signature authorises an execution, not a call shape.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';
import type { DeviceCall, HeldCoin } from '../../src/grants/index.ts';
import { Account, V1_MISMATCH } from './AccountSimulator.ts';

const COLOR = new Uint8Array(32).fill(0x33);
const BOB = { bytes: new Uint8Array(32).fill(0xb0) };
const SHOP = { bytes: new Uint8Array(32).fill(0x5e) };
const ENTRY = new Uint8Array(192).fill(0xee);

const held = (value: bigint, mtIndex = 17n): HeldCoin => ({ nonce: new Uint8Array(randomBytes(32)), color: COLOR, value, mtIndex });

describe('shielded custody on the JubJub device arm', () => {
  let account: Account;

  beforeEach(async () => {
    account = await Account.deploy();
    await account.activate();
  });

  it('a deposit claims the coin and appends its inbox entry, permissionless', async () => {
    const coin = held(4000n);
    await account.circuits.deposit_shielded({ nonce: coin.nonce, color: coin.color, value: coin.value }, ENTRY);
    const state = await account.state();
    assert.equal(state.inbox_count, 1n);
    assert.deepEqual(state.inbox.lookup(0n), ENTRY);
    assert.equal(state.auth_nonce, 0n, 'AUTH-8: a deposit does not touch auth_nonce');
  });

  describe('spending a held coin of 4000', () => {
    let coin: HeldCoin;

    beforeEach(async () => {
      coin = held(4000n);
      await account.holdCoin(coin);
    });

    const spend = (amount: bigint): DeviceCall => ({ circuit: 'withdraw_shielded', recipient: BOB.bytes, color: COLOR, amount, coin });

    it('pays the recipient and returns the surviving change privately', async () => {
      const change = await account.asDevice(account.bootDevice, spend(1500n), (auth) =>
        account.circuits.withdraw_shielded_with_jubjub(BOB, COLOR, 1500n, ...auth),
      );
      assert.equal(change.is_some, true);
      assert.equal(change.value.value, 2500n);
      assert.deepEqual(change.value.color, COLOR);
      assert.notDeepEqual(change.value.nonce, coin.nonce, 'the change is a new coin, not the one consumed');
      assert.equal((await account.state()).auth_nonce, 1n);
    });

    it('returns no change when the whole coin is spent', async () => {
      const change = await account.asDevice(account.bootDevice, spend(4000n), (auth) =>
        account.circuits.withdraw_shielded_with_jubjub(BOB, COLOR, 4000n, ...auth),
      );
      assert.equal(change.is_some, false);
    });

    it('to a contract, returns the sent coin beside the change', async () => {
      const call: DeviceCall = { circuit: 'withdraw_shielded_to_contract', recipient: SHOP.bytes, color: COLOR, amount: 1000n, coin };
      const [sent, change] = await account.asDevice(account.bootDevice, call, (auth) =>
        account.circuits.withdraw_shielded_to_contract_with_jubjub(SHOP, COLOR, 1000n, ...auth),
      );
      assert.equal(sent.value, 1000n);
      assert.equal(change.value.value, 3000n);
    });

    it('AUTH-10: a signature over one coin does not spend another the store is changed to', async () => {
      const auth = await account.authorise(account.bootDevice, spend(1500n));
      await account.holdCoin({ ...coin, mtIndex: coin.mtIndex + 1n });
      await assert.rejects(account.circuits.withdraw_shielded_with_jubjub(BOB, COLOR, 1500n, ...auth), V1_MISMATCH);
      assert.equal((await account.state()).auth_nonce, 0n);
    });
  });
});
