// The caller revision of the grants draft (sections 4.5, 5.1 rule 7 and
// 6.2.1): a grant pinned to one calling contract is spent only when the ledger
// names that contract as the account's immediate caller; an unpinned grant
// never reads the caller. The record keeps only the pin's salted commitment.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';
import type { PublicAddress } from '@midnight-ntwrk/compact-runtime';
import {
  type GrantCall,
  type GrantScope,
  type HeldCoin,
  callerCommitPreimage,
  grantIdFor,
  hexOf,
  issueArguments,
  issueCall,
  issueRuleRefusal,
  sha256,
  v1PublicKey,
  v1SecretKey,
} from '../../src/index.ts';
import { Account } from './AccountSimulator.ts';
import { K256Device } from './devices.ts';
import { AGENT_CLIENT_ID, ALICE, COLOR, SHOP, inboxEntry } from './fixtures.ts';
import { JubjubGrantee, K256Grantee } from './grantees.ts';
import { readOnlyScope, spendScope } from './grants.ts';

const OTHER_SHOP = new Uint8Array(32).fill(0x6f);
const asContract = (address: Uint8Array): PublicAddress => ({ tag: 'contract', address: hexOf(address) });
const asUser = (address: Uint8Array): PublicAddress => ({ tag: 'user', address: hexOf(address) });

const unshieldedCall = (amount: bigint): GrantCall => ({ operation: 'withdraw_unshielded', color: COLOR, amount, recipient: ALICE.bytes });
const pinned = (overrides: Partial<GrantScope> = {}): GrantScope => spendScope({ caller: SHOP.bytes, ...overrides });

describe('issuing a grant pinned to a calling contract', () => {
  let account: Account;

  beforeEach(async () => {
    account = await Account.active();
  });

  it('records the salted commitment to the caller, and zero for an unpinned grant', async () => {
    const [shopAgent, anyAgent] = [new JubjubGrantee(), new JubjubGrantee()];
    const scope = pinned();
    const shopId = await account.issueTo(shopAgent, scope);
    const anyId = await account.issueTo(anyAgent, spendScope(), AGENT_CLIENT_ID, 1);
    const { grants } = await account.state();
    assert.equal(hexOf(grants.lookup(shopId).scope.caller_commit), hexOf(sha256(callerCommitPreimage(scope.salt, SHOP.bytes))));
    assert.equal(hexOf(grants.lookup(anyId).scope.caller_commit), hexOf(new Uint8Array(32)));
  });

  it('refuses a read-only grant with a caller (rule 7), as the client does', async () => {
    const scope = { ...readOnlyScope(), caller: SHOP.bytes };
    assert.equal(issueRuleRefusal(scope), 'read-only scope with a caller');
    const id = grantIdFor(account.self, { arm: 'v1', pk: v1PublicKey(v1SecretKey()) }, AGENT_CLIENT_ID);
    await assert.rejects(
      account.asDevice(account.bootDevice, issueCall(id, scope), (auth) => account.circuits.issue_grant_with_jubjub(...issueArguments(id, scope), ...auth)),
      /read-only scope with a caller/,
    );
  });

  // On a k1 owner device: a JubJub challenge is ground to fit a field
  // element, so a changed one is refused before its signature is checked.
  it('refuses a caller other than the one the owner signed: the scope digest binds it', async () => {
    const owned = await Account.bornOn(new K256Device());
    await owned.activate();
    const scope = pinned();
    const id = grantIdFor(owned.self, { arm: 'v1', pk: v1PublicKey(v1SecretKey()) }, AGENT_CLIENT_ID);
    const auth = await owned.authorise(owned.bootDevice, issueCall(id, scope));
    await assert.rejects(owned.circuits.issue_grant_with_k256(...issueArguments(id, { ...scope, caller: OTHER_SHOP }), ...auth), /invalid signature/);
    await assert.rejects(owned.circuits.issue_grant_with_k256(...issueArguments(id, { ...scope, caller: undefined }), ...auth), /invalid signature/);
  });
});

describe('spending under a pinned grant', () => {
  let account: Account;
  let agent: JubjubGrantee;

  const spend = (amount: bigint) =>
    account.asGrantee(agent, unshieldedCall(amount), (auth) => account.circuits.withdraw_unshielded_with_grant_jubjub(COLOR, amount, ALICE, ...auth));

  beforeEach(async () => {
    account = await Account.active();
    await account.circuits.deposit_unshielded(COLOR, 1000n);
    agent = new JubjubGrantee();
    await account.issueTo(agent, pinned());
  });

  it('pays when the pinned contract calls the account', async () => {
    await account.calledBy(asContract(SHOP.bytes), () => spend(100n));
    assert.equal((await account.state()).unshielded_balances.lookup(COLOR), 900n);
  });

  it('refuses another contract as the caller', async () => {
    await assert.rejects(account.calledBy(asContract(OTHER_SHOP), () => spend(100n)), /caller not granted/);
  });

  it('refuses a top-level call, and a user as the caller', async () => {
    await assert.rejects(spend(100n), /caller not a contract/);
    await assert.rejects(account.calledBy(asUser(SHOP.bytes), () => spend(100n)), /caller not a contract/);
    assert.equal((await account.state()).unshielded_balances.lookup(COLOR), 1000n);
  });
});

describe('spending under an unpinned grant', () => {
  it('pays at top level and under any calling contract', async () => {
    const account = await Account.active();
    await account.circuits.deposit_unshielded(COLOR, 1000n);
    const agent = new K256Grantee();
    await account.issueTo(agent, spendScope());
    const spend = (amount: bigint) =>
      account.asGrantee(agent, unshieldedCall(amount), (auth) => account.circuits.withdraw_unshielded_with_grant_k256(COLOR, amount, ALICE, ...auth));
    await spend(100n);
    await account.calledBy(asContract(OTHER_SHOP), () => spend(50n));
    assert.equal((await account.state()).unshielded_balances.lookup(COLOR), 850n);
  });
});

describe('a shielded spend to a contract under a pinned grant', () => {
  it('pays only when the pinned contract calls, on the k1 grantee arm', async () => {
    const account = await Account.active();
    const coin: HeldCoin = { nonce: new Uint8Array(randomBytes(32)), color: COLOR, value: 4000n, mtIndex: 9n };
    await account.holdCoin(coin);
    const agent = new K256Grantee();
    await account.issueTo(
      agent,
      pinned({
        withdrawUnshielded: false,
        withdrawShieldedToContract: true,
        read: true,
        readPkHash: new Uint8Array(32).fill(0x99),
        object: { color: COLOR, recipientKind: 0, recipient: new Uint8Array(32), maxCoinValue: 5000n },
        perCallCap: 1000n,
        cap: 3000n,
      }),
    );
    const changeEntry = inboxEntry(0xce);
    const encPk = (await account.state()).enc_key;
    const call: GrantCall = { operation: 'withdraw_shielded_to_contract', recipient: SHOP.bytes, color: COLOR, amount: 700n, changeEntry, encPk, coin };
    const pay = () =>
      account.asGrantee(agent, call, (auth) => account.circuits.withdraw_shielded_to_contract_with_grant_k256(SHOP, COLOR, 700n, changeEntry, encPk, ...auth));
    await assert.rejects(pay(), /caller not a contract/);
    const [sent] = await account.calledBy(asContract(SHOP.bytes), pay);
    assert.equal(sent.value, 700n);
  });
});
