// The grant lifecycle (grants draft sections 5.1, 7.1 and 7.2) on both device
// arms: what `issue_grant` writes, the issue rules, re-issue over live,
// tombstoned and cleared records, `revoke_grant` and `revoke_all_grants`.

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import {
  type Bytes32,
  type GrantScope,
  grantIdFor,
  hexOf,
  issueArguments,
  issueCall,
  issueRuleRefusal,
  k1PublicKey,
  k1SecretKey,
  objectCommitPreimage,
  rpCommitPreimage,
  sha256,
  spentCommitPreimage,
  v1PublicKey,
  v1SecretKey,
} from '../../src/index.ts';
import { Account } from './AccountSimulator.ts';
import { K256Device } from './devices.ts';
import { AGENT_CLIENT_ID } from './fixtures.ts';
import { readOnlyScope, spendScope } from './grants.ts';


const issue = (account: Account, grantId: Bytes32, scope: GrantScope) =>
  account.asDevice(account.bootDevice, issueCall(grantId, scope), (auth) =>
    account.circuits.issue_grant_with_jubjub(...issueArguments(grantId, scope), ...auth),
  );

const revoke = (account: Account, grantId: Bytes32) =>
  account.asDevice(account.bootDevice, { circuit: 'revoke_grant', grantId }, (auth) => account.circuits.revoke_grant_with_jubjub(grantId, ...auth));

const revokeAll = (account: Account) =>
  account.asDevice(account.bootDevice, { circuit: 'revoke_all_grants' }, (auth) => account.circuits.revoke_all_grants_with_jubjub(...auth));

describe('issue_grant on the JubJub device arm', () => {
  let account: Account;
  let grantId: Bytes32;

  beforeEach(async () => {
    account = await Account.active();
    grantId = grantIdFor(account.self, { arm: 'v1', pk: v1PublicKey(v1SecretKey()) }, AGENT_CLIENT_ID);
  });

  it('writes the whole record from ledger state and the signed plaintext scope', async () => {
    const scope = spendScope();
    await issue(account, grantId, scope);
    const state = await account.state();
    const record = state.grants.lookup(grantId);
    assert.equal(record.epoch, state.device_epoch);
    assert.equal(record.gen, state.grant_generation);
    assert.equal(record.issued_at, state.auth_nonce, 'issued_at is auth_nonce as the seam advanced it');
    assert.equal(record.nonce, 0n);
    assert.equal(hexOf(record.spent_commit), hexOf(sha256(spentCommitPreimage(scope.salt, 0n))));
    assert.equal(record.active, true);
    assert.equal(hexOf(record.scope.object_commit), hexOf(sha256(objectCommitPreimage(scope.salt, scope.object))));
    assert.equal(hexOf(record.scope.rp_commit), hexOf(sha256(rpCommitPreimage(scope.salt, scope.rpIdHash))));
    assert.deepEqual(
      [record.scope.op_withdraw_unshielded, record.scope.per_call_cap, record.scope.cap, record.scope.expires_at],
      [true, scope.perCallCap, scope.cap, scope.expiresAt],
    );
  });

  it('is device-gated and leaves the device set as the seam left it (GR-12)', async () => {
    await issue(account, grantId, spendScope());
    const state = await account.state();
    assert.equal(state.auth_nonce, 1n);
    assert.equal(state.round, 2n);
    assert.equal(state.device_count, 1n);
  });

  it('issues a read-only grant, whose object is all zero (rule 7)', async () => {
    await issue(account, grantId, readOnlyScope());
    assert.equal((await account.state()).grants.lookup(grantId).scope.read, true);
  });

  describe('the issue rules of section 5.1, each refused on its own', () => {
    const cases: readonly (readonly [string, () => GrantScope, RegExp])[] = [
      ['1: no operation and no read', () => ({ ...readOnlyScope(), read: false }), /empty scope/],
      ['2: a shielded flag without read', () => spendScope({ withdrawShielded: true }), /shielded scope without read/],
      ['3: a per-call cap above the cap', () => spendScope({ perCallCap: 500n, object: { ...spendScope().object, maxCoinValue: 500n } }), /per-call cap above cap/],
      ['4: a spend flag with a zero cap', () => spendScope({ perCallCap: 0n, cap: 0n }), /spend scope without a usable cap/],
      ['4: a max coin value below the per-call cap', () => spendScope({ object: { ...spendScope().object, maxCoinValue: 99n } }), /spend scope without a usable cap/],
      ['5: read without a read_pk_hash', () => ({ ...readOnlyScope(), readPkHash: new Uint8Array(32) }), /read scope without read_pk_hash/],
      ['6: a rate window', () => spendScope({ windowLen: 60n }), /rate windows are reserved/],
      ['7: a read-only scope with a color', () => ({ ...readOnlyScope(), object: { ...readOnlyScope().object, color: new Uint8Array(32).fill(1) } }), /read-only scope with an object/],
    ];
    for (const [rule, scope, needle] of cases) {
      it(rule, async () => {
        const refused = scope();
        assert.match(issueRuleRefusal(refused) ?? '', needle);
        await assert.rejects(issue(account, grantId, refused), needle);
        assert.equal((await account.state()).grants.member(grantId), false);
      });
    }

    it('are passed by a spend scope and a read-only scope, on the client as on chain', () => {
      assert.equal(issueRuleRefusal(spendScope()), undefined);
      assert.equal(issueRuleRefusal(readOnlyScope()), undefined);
    });
  });

  describe('re-issue', () => {
    beforeEach(async () => {
      await issue(account, grantId, spendScope());
    });

    it('is refused over a live record', async () => {
      await assert.rejects(issue(account, grantId, spendScope()), /grant already active/);
    });

    it('succeeds over a tombstone, as a new incarnation with a fresh issued_at', async () => {
      const first = (await account.state()).grants.lookup(grantId).issued_at;
      await revoke(account, grantId);
      await issue(account, grantId, spendScope());
      const record = (await account.state()).grants.lookup(grantId);
      assert.equal(record.active, true);
      assert.ok(record.issued_at > first);
    });

    it('succeeds after revoke_all_grants, which cleared the record', async () => {
      await revokeAll(account);
      await issue(account, grantId, spendScope());
      assert.equal((await account.state()).grants.lookup(grantId).gen, 1n);
    });
  });
});

describe('revoke_grant and revoke_all_grants', () => {
  let account: Account;
  let grantId: Bytes32;

  beforeEach(async () => {
    account = await Account.active();
    grantId = grantIdFor(account.self, { arm: 'v1', pk: v1PublicKey(v1SecretKey()) }, AGENT_CLIENT_ID);
    await issue(account, grantId, spendScope());
  });

  it('revoke_grant leaves a tombstone that changes nothing else in the record', async () => {
    const before = (await account.state()).grants.lookup(grantId);
    await revoke(account, grantId);
    const after = (await account.state()).grants.lookup(grantId);
    assert.deepEqual({ ...after, active: true }, before);
    assert.equal(after.active, false);
  });

  it('refuses to revoke an unknown grant', async () => {
    await assert.rejects(revoke(account, new Uint8Array(32).fill(7)), /unknown grant/);
  });

  it('refuses to revoke a tombstone', async () => {
    await revoke(account, grantId);
    await assert.rejects(revoke(account, grantId), /grant not live/);
  });

  it('revoke_all_grants bumps the generation and clears the register', async () => {
    const other = grantIdFor(account.self, { arm: 'v1', pk: v1PublicKey(v1SecretKey()) }, AGENT_CLIENT_ID, 1);
    await issue(account, other, spendScope());
    await revokeAll(account);
    const state = await account.state();
    assert.equal(state.grant_generation, 1n);
    assert.equal(state.grants.isEmpty(), true);
  });

  it('two slots of one key are two records, and revoking one leaves the other', async () => {
    const key = { arm: 'v1', pk: v1PublicKey(v1SecretKey()) } as const;
    const [slot0, slot1] = [grantIdFor(account.self, key, AGENT_CLIENT_ID, 0), grantIdFor(account.self, key, AGENT_CLIENT_ID, 1)];
    await issue(account, slot0, spendScope());
    await issue(account, slot1, spendScope());
    await revoke(account, slot0);
    const state = await account.state();
    assert.equal(state.grants.lookup(slot0).active, false);
    assert.equal(state.grants.lookup(slot1).active, true);
  });
});

describe('the lifecycle on the k1 device arm', () => {
  it('issues, revokes and revokes all under a k1 device', async () => {
    const account = await Account.bornOn(new K256Device());
    await account.activate();
    const device = account.bootDevice;
    const grantId = grantIdFor(account.self, { arm: 'k1', pk: k1PublicKey(k1SecretKey()), envelope: 0 }, AGENT_CLIENT_ID);
    const scope = spendScope();
    await account.asDevice(device, issueCall(grantId, scope), (auth) => account.circuits.issue_grant_with_k256(...issueArguments(grantId, scope), ...auth));
    assert.equal((await account.state()).grants.lookup(grantId).active, true);
    await account.asDevice(device, { circuit: 'revoke_grant', grantId }, (auth) => account.circuits.revoke_grant_with_k256(grantId, ...auth));
    assert.equal((await account.state()).grants.lookup(grantId).active, false);
    await account.asDevice(device, { circuit: 'revoke_all_grants' }, (auth) => account.circuits.revoke_all_grants_with_k256(...auth));
    assert.equal((await account.state()).grant_generation, 1n);
  });

  it('a k1 signature over a different scope does not issue', async () => {
    const account = await Account.bornOn(new K256Device());
    await account.activate();
    const grantId = grantIdFor(account.self, { arm: 'k1', pk: k1PublicKey(k1SecretKey()), envelope: 0 }, AGENT_CLIENT_ID);
    const signed = spendScope();
    const auth = await account.authorise(account.bootDevice, issueCall(grantId, signed));
    await assert.rejects(account.circuits.issue_grant_with_k256(...issueArguments(grantId, { ...signed, cap: 900n }), ...auth), /invalid signature/);
  });
});
