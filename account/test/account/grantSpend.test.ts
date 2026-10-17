// A grantee spending under its grant (grants draft sections 6.1 to 6.3,
// Testing item 1): each twin on both grantee arms executes within scope, the
// record's `nonce` and `spent_commit` advance, `round` advances, and
// `auth_nonce` and the device set are untouched (GR-5, GR-12, GR-13).

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';
import { type GrantCall, type GrantScope, type HeldCoin, hexOf, sha256, spentCommitPreimage } from '../../src/index.ts';
import { Account } from './AccountSimulator.ts';
import { ALICE, BOB, COLOR, SHOP, inboxEntry } from './fixtures.ts';
import { JubjubGrantee, K256Grantee } from './grantees.ts';
import { spendScope } from './grants.ts';

const READ_PK_HASH = new Uint8Array(32).fill(0x99);
const CHANGE_ENTRY = inboxEntry(0xce);

const unshieldedCall = (amount: bigint): GrantCall => ({ operation: 'withdraw_unshielded', color: COLOR, amount, recipient: ALICE.bytes });

// Shielded and contract-recipient spends of COLOR, per call up to 1000, 3000
// in total, from coins of at most 5000; shielded scopes imply read.
const shieldedScope = (): GrantScope =>
  spendScope({
    withdrawUnshielded: false,
    withdrawShielded: true,
    withdrawShieldedToContract: true,
    read: true,
    readPkHash: READ_PK_HASH,
    object: { color: COLOR, recipientKind: 0, recipient: new Uint8Array(32), maxCoinValue: 5000n },
    perCallCap: 1000n,
    cap: 3000n,
  });

const heldCoin = (value: bigint): HeldCoin => ({ nonce: new Uint8Array(randomBytes(32)), color: COLOR, value, mtIndex: 9n });

describe('unshielded grant spends', () => {
  let account: Account;

  beforeEach(async () => {
    account = await Account.active();
    await account.circuits.deposit_unshielded(COLOR, 1000n);
  });

  it('on the JubJub arm: pays, advances the record and round, leaves auth_nonce', async () => {
    const agent = new JubjubGrantee();
    const scope = spendScope();
    const id = await account.issueTo(agent, scope);
    const before = await account.state();

    await account.asGrantee(agent, unshieldedCall(100n), (auth) => account.circuits.withdraw_unshielded_with_grant_jubjub(COLOR, 100n, ALICE, ...auth));

    const after = await account.state();
    const record = after.grants.lookup(id);
    assert.equal(after.unshielded_balances.lookup(COLOR), 900n);
    assert.equal(record.nonce, 1n);
    assert.equal(hexOf(record.spent_commit), hexOf(sha256(spentCommitPreimage(scope.salt, 100n))));
    assert.equal(after.round, before.round + 1n);
    assert.equal(after.auth_nonce, before.auth_nonce, 'GR-5: a grant call never advances auth_nonce');
    assert.equal(after.device_count, before.device_count);
  });

  it('on the k1 arm, twice: the second call signs over the advanced nonce and cumulative spend', async () => {
    const agent = new K256Grantee();
    const id = await account.issueTo(agent, spendScope());
    for (const amount of [100n, 50n]) {
      await account.asGrantee(agent, unshieldedCall(amount), (auth) => account.circuits.withdraw_unshielded_with_grant_k256(COLOR, amount, ALICE, ...auth));
    }
    const state = await account.state();
    assert.equal(state.grants.lookup(id).nonce, 2n);
    assert.equal(state.unshielded_balances.lookup(COLOR), 850n);
    assert.equal(agent.spent, 150n);
  });
});

describe('shielded grant spends', () => {
  let account: Account;
  let coin: HeldCoin;

  beforeEach(async () => {
    account = await Account.active();
    coin = heldCoin(4000n);
    await account.holdCoin(coin);
  });

  const shieldedCall = async (operation: 'withdraw_shielded' | 'withdraw_shielded_to_contract', recipient: Uint8Array, amount: bigint): Promise<GrantCall> => ({
    operation,
    recipient,
    color: COLOR,
    amount,
    changeEntry: CHANGE_ENTRY,
    encPk: (await account.state()).enc_key,
    coin,
  });

  it('on the JubJub arm: pays, returns the change and appends its entry to the inbox', async () => {
    const agent = new JubjubGrantee();
    await account.issueTo(agent, shieldedScope());
    const call = await shieldedCall('withdraw_shielded', BOB.bytes, 1000n);
    const encPk = (await account.state()).enc_key;
    const change = await account.asGrantee(agent, call, (auth) =>
      account.circuits.withdraw_shielded_with_grant_jubjub(BOB, COLOR, 1000n, CHANGE_ENTRY, encPk, ...auth),
    );
    const state = await account.state();
    assert.equal(change.value.value, 3000n);
    assert.equal(state.inbox_count, 1n);
    assert.deepEqual(state.inbox.lookup(0n), CHANGE_ENTRY);
  });

  it('on the JubJub arm: a spend of the whole coin has no change and appends nothing', async () => {
    const whole = heldCoin(1000n);
    await account.holdCoin(whole);
    coin = whole;
    const agent = new JubjubGrantee();
    await account.issueTo(agent, shieldedScope());
    const encPk = (await account.state()).enc_key;
    const change = await account.asGrantee(agent, await shieldedCall('withdraw_shielded', BOB.bytes, 1000n), (auth) =>
      account.circuits.withdraw_shielded_with_grant_jubjub(BOB, COLOR, 1000n, CHANGE_ENTRY, encPk, ...auth),
    );
    assert.equal(change.is_some, false);
    assert.equal((await account.state()).inbox_count, 0n);
  });

  it('on the k1 arm, to a contract: returns the sent coin beside the change', async () => {
    const agent = new K256Grantee();
    await account.issueTo(agent, shieldedScope());
    const encPk = (await account.state()).enc_key;
    const [sent, change] = await account.asGrantee(agent, await shieldedCall('withdraw_shielded_to_contract', SHOP.bytes, 700n), (auth) =>
      account.circuits.withdraw_shielded_to_contract_with_grant_k256(SHOP, COLOR, 700n, CHANGE_ENTRY, encPk, ...auth),
    );
    assert.equal(sent.value, 700n);
    assert.equal(change.value.value, 3300n);
  });

  it('on the JubJub arm, to a contract, and on the k1 arm, to a key', async () => {
    const [v1, k1] = [new JubjubGrantee(), new K256Grantee()];
    await account.issueTo(v1, shieldedScope(), undefined, 0);
    await account.issueTo(k1, shieldedScope(), undefined, 1);
    const encPk = (await account.state()).enc_key;
    await account.asGrantee(v1, await shieldedCall('withdraw_shielded_to_contract', SHOP.bytes, 500n), (auth) =>
      account.circuits.withdraw_shielded_to_contract_with_grant_jubjub(SHOP, COLOR, 500n, CHANGE_ENTRY, encPk, ...auth),
    );
    await account.asGrantee(k1, await shieldedCall('withdraw_shielded', BOB.bytes, 500n), (auth) =>
      account.circuits.withdraw_shielded_with_grant_k256(BOB, COLOR, 500n, CHANGE_ENTRY, encPk, ...auth),
    );
    assert.equal((await account.state()).inbox_count, 2n);
  });
});
