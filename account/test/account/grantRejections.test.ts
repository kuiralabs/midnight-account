// The grants draft's rejection matrix (Testing item 2): the same grant call
// aborts under each single fault and changes nothing. Where the draft says a
// suite MUST NOT name one refusal it admits every one it allows: a replay
// admits any step-5 needle, and a mismatched v1 authorisation admits the
// challenge cast's range error beside `invalid grant signature` (6.2, 6.4).

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { type GrantCall, type GrantScope, type HeldCoin, JUBJUB_IDENTITY, JUBJUB_ORDER, hexOf } from '../../src/index.ts';
import { Account } from './AccountSimulator.ts';
import { JubjubDevice } from './devices.ts';
import { ALICE, BOB, COLOR, inboxEntry } from './fixtures.ts';
import { type K1GrantAuthorisation, JubjubGrantee, K256Grantee, type V1GrantAuthorisation } from './grantees.ts';
import { spendScope } from './grants.ts';
import { toRuntimePoint } from './runtime.ts';

const STEP_5 = /object opening does not match|over the per-call cap|spent opening does not match|over the cap|recipient not granted|coin above max_coin_value|stale enc_pk/;
const V1_GRANT_MISMATCH = /invalid grant signature|exceeds maximum value \d+ of Field type/;
const READ_PK_HASH = new Uint8Array(32).fill(0x99);
const CHANGE_ENTRY = inboxEntry(0xce);
const U128_MAX = (1n << 128n) - 1n;

const unshielded = (amount: bigint, recipient = ALICE.bytes): GrantCall => ({ operation: 'withdraw_unshielded', color: COLOR, amount, recipient });

const shieldedScope = (overrides: Partial<GrantScope> = {}): GrantScope =>
  spendScope({
    withdrawUnshielded: false,
    withdrawShielded: true,
    read: true,
    readPkHash: READ_PK_HASH,
    object: { color: COLOR, recipientKind: 0, recipient: new Uint8Array(32), maxCoinValue: 5000n },
    perCallCap: 1000n,
    cap: 3000n,
    ...overrides,
  });

// A fingerprint of everything a refused call must leave as it was.
const snapshot = async (account: Account<JubjubDevice>, grantId: Uint8Array): Promise<string> => {
  const state = await account.state();
  const record = state.grants.member(grantId) ? state.grants.lookup(grantId) : undefined;
  return JSON.stringify({
    round: String(state.round),
    authNonce: String(state.auth_nonce),
    devices: String(state.device_count),
    inbox: String(state.inbox_count),
    encKey: hexOf(state.enc_key),
    balance: String(state.unshielded_balances.member(COLOR) ? state.unshielded_balances.lookup(COLOR) : 0n),
    nonce: String(record?.nonce),
    spent: record === undefined ? '' : hexOf(record.spent_commit),
    active: String(record?.active),
  });
};

const refusedWithoutChange = async (account: Account<JubjubDevice>, grantId: Uint8Array, call: Promise<unknown>, needle: RegExp): Promise<void> => {
  const before = await snapshot(account, grantId);
  await assert.rejects(call, needle);
  assert.equal(await snapshot(account, grantId), before, 'a refused call changes nothing');
};

describe('the rejection matrix, unshielded, JubJub grantee arm', () => {
  let account: Account<JubjubDevice>;
  let agent: JubjubGrantee;
  let id: Uint8Array;

  const spend = (amount: bigint, auth: V1GrantAuthorisation, recipient = ALICE) =>
    account.circuits.withdraw_unshielded_with_grant_jubjub(COLOR, amount, recipient, ...auth);

  // A fresh grantee under its own scope, for the rows that need one.
  const issue = async (scope: GrantScope): Promise<void> => {
    agent = new JubjubGrantee();
    id = await account.issueTo(agent, scope);
  };

  beforeEach(async () => {
    account = await Account.active();
    await account.circuits.deposit_unshielded(COLOR, 1000n);
    agent = new JubjubGrantee();
    await issue(spendScope());
  });

  it('an operation the grant does not admit', async () => {
    await issue(spendScope({ withdrawUnshielded: false, withdrawShielded: true, read: true, readPkHash: READ_PK_HASH }));
    await refusedWithoutChange(account, id, spend(10n, await account.authoriseGrant(agent, unshielded(10n))), /operation not granted/);
  });

  it('over per_call_cap', async () => {
    await refusedWithoutChange(account, id, spend(101n, await account.authoriseGrant(agent, unshielded(101n))), /over the per-call cap/);
  });

  it('over cap, cumulatively', async () => {
    for (let i = 0; i < 4; i++) await account.asGrantee(agent, unshielded(100n), (auth) => spend(100n, auth));
    await refusedWithoutChange(account, id, spend(100n, await account.authoriseGrant(agent, unshielded(100n))), /over the cap/);
  });

  it('a cumulative wrap attempt fails the cap, never the narrowing cast', async () => {
    await issue(spendScope({ perCallCap: U128_MAX, cap: U128_MAX, object: { ...spendScope().object, maxCoinValue: U128_MAX } }));
    await account.asGrantee(agent, unshielded(1n), (auth) => spend(1n, auth));
    await refusedWithoutChange(account, id, spend(U128_MAX, await account.authoriseGrant(agent, unshielded(U128_MAX))), /over the cap/);
  });

  it('a wrong spent_prev opening', async () => {
    await account.asGrantee(agent, unshielded(100n), (auth) => spend(100n, auth));
    agent.spent = 0n;
    await refusedWithoutChange(account, id, spend(50n, await account.authoriseGrant(agent, unshielded(50n))), /spent opening does not match/);
  });

  it('a wrong recipient under a pin', async () => {
    await issue(spendScope({ object: { ...spendScope().object, recipientKind: 1, recipient: ALICE.bytes } }));
    await refusedWithoutChange(account, id, spend(10n, await account.authoriseGrant(agent, unshielded(10n, BOB.bytes)), BOB), /recipient not granted/);
  });

  it('identical resubmission after success, refused at a step-5 predicate', async () => {
    const auth = await account.authoriseGrant(agent, unshielded(100n));
    await spend(100n, auth);
    await refusedWithoutChange(account, id, spend(100n, auth), STEP_5);
  });

  it('revoked', async () => {
    await account.asDevice(account.bootDevice, { circuit: 'revoke_grant', grantId: id }, (auth) => account.circuits.revoke_grant_with_jubjub(id, ...auth));
    await refusedWithoutChange(account, id, spend(10n, await account.authoriseGrant(agent, unshielded(10n))), /grant not live/);
  });

  it('after revoke_all_grants, whose reset leaves the record absent', async () => {
    await account.asDevice(account.bootDevice, { circuit: 'revoke_all_grants' }, (auth) => account.circuits.revoke_all_grants_with_jubjub(...auth));
    await refusedWithoutChange(account, id, spend(10n, await account.authoriseGrant(agent, unshielded(10n))), /unknown grant/);
  });

  it('a prior incarnation’s signature against a re-issue', async () => {
    const prior = await account.authoriseGrant(agent, unshielded(10n));
    await account.asDevice(account.bootDevice, { circuit: 'revoke_grant', grantId: id }, (auth) => account.circuits.revoke_grant_with_jubjub(id, ...auth));
    await account.issueTo(agent, spendScope());
    await refusedWithoutChange(account, id, spend(10n, prior), new RegExp(`${STEP_5.source}|${V1_GRANT_MISMATCH.source}`));
  });

  it('the vacuous-verifier control: a response that is not the grantee’s', async () => {
    const [pk, origin, slot, salt, kind, pinned, max, spentPrev, sigR, sigS, grind] = await account.authoriseGrant(agent, unshielded(10n));
    const forged: V1GrantAuthorisation = [pk, origin, slot, salt, kind, pinned, max, spentPrev, sigR, (sigS + 1n) % JUBJUB_ORDER, grind];
    await refusedWithoutChange(account, id, spend(10n, forged), V1_GRANT_MISMATCH);
  });

  it('a signature over another amount', async () => {
    await refusedWithoutChange(account, id, spend(20n, await account.authoriseGrant(agent, unshielded(10n))), V1_GRANT_MISMATCH);
  });

  it('the JubJub identity as the grantee key', async () => {
    const [, ...rest] = await account.authoriseGrant(agent, unshielded(10n));
    await refusedWithoutChange(account, id, spend(10n, [toRuntimePoint(JUBJUB_IDENTITY), ...rest]), /grantee key of small order/);
  });

  it('a grantee key calling a device-gated circuit', async () => {
    const asDevice = new JubjubDevice(agent.sk);
    const newKey = new Uint8Array(32).fill(3);
    await refusedWithoutChange(
      account,
      id,
      account.asDevice(asDevice, { circuit: 'rotate_enc_key', newKey }, (auth) => account.circuits.rotate_enc_key_with_jubjub(newKey, ...auth)),
      /unknown device/,
    );
  });

  it('the GR-2 control: a device key issued as a grantee is not refused, and spends', async () => {
    const deviceAsGrantee = new JubjubGrantee(account.bootDevice.sk);
    await account.issueTo(deviceAsGrantee, spendScope(), undefined, 1);
    await account.asGrantee(deviceAsGrantee, unshielded(10n), (auth) => spend(10n, auth));
    assert.equal((await account.state()).unshielded_balances.lookup(COLOR), 990n);
  });
});

describe('the rejection matrix, shielded, JubJub grantee arm', () => {
  let account: Account<JubjubDevice>;
  let agent: JubjubGrantee;
  let id: Uint8Array;
  let coin: HeldCoin;

  beforeEach(async () => {
    account = await Account.active();
    agent = new JubjubGrantee();
    id = await account.issueTo(agent, shieldedScope());
    coin = { nonce: new Uint8Array(randomBytes(32)), color: COLOR, value: 4000n, mtIndex: 5n };
    await account.holdCoin(coin);
  });

  const attempt = async (spent: HeldCoin, encPk?: Uint8Array): Promise<unknown> => {
    const key = encPk ?? (await account.state()).enc_key;
    const call: GrantCall = { operation: 'withdraw_shielded', recipient: BOB.bytes, color: COLOR, amount: 500n, changeEntry: CHANGE_ENTRY, encPk: key, coin: spent };
    const auth = await account.authoriseGrant(agent, call);
    return account.circuits.withdraw_shielded_with_grant_jubjub(BOB, COLOR, 500n, CHANGE_ENTRY, key, ...auth);
  };

  it('a witness coin of another color', async () => {
    const other = { ...coin, color: new Uint8Array(32).fill(0x44) };
    await account.sim.updatePrivateState((prev) => ({
      coins: { ...prev.coins, [hexOf(COLOR)]: { nonce: other.nonce, color: other.color, value: other.value, mt_index: other.mtIndex } },
    }));
    await refusedWithoutChange(account, id, attempt(other), /object opening does not match/);
  });

  it('a witness coin above max_coin_value', async () => {
    const large = { ...coin, value: 6000n };
    await account.holdCoin(large);
    await refusedWithoutChange(account, id, attempt(large), /coin above max_coin_value/);
  });

  it('a stale enc_pk', async () => {
    await refusedWithoutChange(account, id, attempt(coin, new Uint8Array(32).fill(0x0e)), /stale enc_pk/);
  });

  it('a recipient-kind mismatch: a user-address pin on a shielded twin', async () => {
    agent = new JubjubGrantee();
    id = await account.issueTo(agent, shieldedScope({ object: { ...shieldedScope().object, recipientKind: 1, recipient: BOB.bytes } }));
    await refusedWithoutChange(account, id, attempt(coin), /recipient not granted/);
  });
});

describe('the rejection matrix, expiry', () => {
  it('a grant expiring in the future executes; the same grant past its expiry is refused', async () => {
    for (const [time, isLive] of [
      [1000, true],
      [2000, false],
    ] as const) {
      const account = await Account.active({ time });
      await account.circuits.deposit_unshielded(COLOR, 100n);
      const agent = new JubjubGrantee();
      const id = await account.issueTo(agent, spendScope({ expiresAt: 1500n }));
      const run = account.asGrantee(agent, unshielded(10n), (auth) => account.circuits.withdraw_unshielded_with_grant_jubjub(COLOR, 10n, ALICE, ...auth));
      if (isLive) await run;
      else await refusedWithoutChange(account, id, run, /grant expired/);
    }
  });

  it('an expired but unrevoked record is live for re-issue, which is refused', async () => {
    const account = await Account.active({ time: 2000 });
    const agent = new JubjubGrantee();
    await account.issueTo(agent, spendScope({ expiresAt: 1500n }));
    await assert.rejects(account.issueTo(agent, spendScope()), /grant already active/);
  });
});

describe('the rejection matrix, k1 grantee arm', () => {
  let account: Account<JubjubDevice>;

  beforeEach(async () => {
    account = await Account.active();
    await account.circuits.deposit_unshielded(COLOR, 1000n);
  });

  const spend = (amount: bigint, auth: K1GrantAuthorisation) => account.circuits.withdraw_unshielded_with_grant_k256(COLOR, amount, ALICE, ...auth);

  it('an envelope-1 grantee is refused in circuit, whatever its flags say', async () => {
    const wallet = new K256Grantee(1);
    const id = await account.issueTo(wallet, spendScope());
    await refusedWithoutChange(account, id, spend(10n, await account.authoriseGrant(wallet, unshielded(10n))), /envelope-1 grantees are read-only/);
  });

  it('a signature under the other envelope', async () => {
    const agent = new K256Grantee(0);
    const id = await account.issueTo(agent, spendScope());
    const sameKeyUnderEnvelope1 = new K256Grantee(1, agent.sk);
    sameKeyUnderEnvelope1.issued = agent.issued;
    const [pk, envelope, origin, slot, salt, kind, pinned, max, spentPrev] = await account.authoriseGrant(agent, unshielded(10n));
    const [, , , , , , , , , otherEnvelopeSig] = await account.authoriseGrant(sameKeyUnderEnvelope1, unshielded(10n));
    await refusedWithoutChange(account, id, spend(10n, [pk, envelope, origin, slot, salt, kind, pinned, max, spentPrev, otherEnvelopeSig]), /invalid grant signature/);
  });

  it('the vacuous-verifier control, and both forms of s', async () => {
    const agent = new K256Grantee();
    const id = await account.issueTo(agent, spendScope());
    const [pk, envelope, origin, slot, salt, kind, pinned, max, spentPrev, { r, s }] = await account.authoriseGrant(agent, unshielded(10n));
    await refusedWithoutChange(account, id, spend(10n, [pk, envelope, origin, slot, salt, kind, pinned, max, spentPrev, { r, s: s + 1n }]), /invalid grant signature/);
    await spend(10n, [pk, envelope, origin, slot, salt, kind, pinned, max, spentPrev, { r, s: secp256k1.Point.CURVE().n - s }]);
  });

  it('a cross-scheme key: a grant issued to a JubJub key is not found through the k1 twin', async () => {
    const v1Agent = new JubjubGrantee();
    const id = await account.issueTo(v1Agent, spendScope());
    const k1Agent = new K256Grantee();
    k1Agent.issued = v1Agent.issued;
    await refusedWithoutChange(account, id, spend(10n, await account.authoriseGrant(k1Agent, unshielded(10n))), /unknown grant/);
  });

  it('the point at infinity as the grantee key, flagged with a real key’s coordinates', async () => {
    const agent = new K256Grantee();
    const id = await account.issueTo(agent, spendScope());
    const [pk, ...rest] = await account.authoriseGrant(agent, unshielded(10n));
    await refusedWithoutChange(account, id, spend(10n, [{ ...pk, identity: true }, ...rest]), /point at infinity/);
  });
});
