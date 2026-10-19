// The bench's vault as the agent's identity and agent store: the keys it
// holds, the running spend per grant incarnation, and a figure an older vault
// kept by slot, adopted on first read. The store's own suite runs in this
// process, over a state directory named before the vault's module loads; the
// other cases run the module in a child process with a state directory of
// their own, since the vault's path is fixed at load.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { agentStoreConformance } from '../src/testing.ts';

const AGENT = fileURLToPath(new URL('../app/benchAgent.ts', import.meta.url));
const ACCOUNT = 'ab'.repeat(32);
const INCARNATION = `${'cd'.repeat(32)}@7`;

const made: string[] = [];
after(() => {
  for (const directory of made) rmSync(directory, { recursive: true, force: true });
});

// A state directory holding `vault` as the agent's vault.
const stateWith = (vault: Record<string, unknown>): string => {
  const directory = mkdtempSync(join(tmpdir(), 'bench-agent-'));
  made.push(directory);
  writeFileSync(join(directory, 'agent.json'), JSON.stringify(vault));
  return directory;
};

const VAULT = { account: ACCOUNT, clientId: 'rdns:io.github.kuiralabs.bench-agent', granteeArm: 'v1', granteeSk: '12345', readSecret: 'ef'.repeat(32) };

// Runs `body` (module code with `identity`, and `store`, the vault's store
// for the grant at slot 1, in scope) against the state directory, and returns
// what it printed.
const withStore = async (state: string, body: string): Promise<string> => {
  const script = `const { vaultIdentity, vaultStore } = await import(${JSON.stringify(AGENT)}); const identity = vaultIdentity(); const store = vaultStore(1); ${body}`;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, MIDNIGHT_ACCOUNT_STATE_DIR: state }, encoding: 'utf8' });
  return stdout.trim();
};

// The store's own suite, over a vault in a state directory of this process.
const suiteState = mkdtempSync(join(tmpdir(), 'bench-agent-suite-'));
made.push(suiteState);
process.env.MIDNIGHT_ACCOUNT_STATE_DIR = suiteState;
delete process.env.BENCH_PROFILE;
const { vaultStore } = await import('../app/benchAgent.ts');
agentStoreConformance('the bench vault', () => {
  writeFileSync(join(suiteState, 'agent.json'), JSON.stringify({ ...VAULT, spent: {} }));
  return vaultStore(1);
});

const vaultIn = (state: string) => JSON.parse(readFileSync(join(state, 'agent.json'), 'utf8'));

describe("the bench's vault as the agent's identity and store", () => {
  it('holds the account, the origin and the keys the vault names', async () => {
    const state = stateWith({ ...VAULT, spent: {} });
    const out = await withStore(state, "console.log(JSON.stringify({ account: identity.account, clientId: identity.clientId, arm: identity.grantee.arm, read: Buffer.from(identity.readSecret).toString('hex') }))");
    assert.deepEqual(JSON.parse(out), { account: ACCOUNT, clientId: VAULT.clientId, arm: 'v1', read: VAULT.readSecret });
  });

  it('starts an incarnation it has never seen from nothing', async () => {
    const state = stateWith({ ...VAULT, spent: {} });
    const out = await withStore(state, `const r = store.runningSpend(${JSON.stringify(INCARNATION)}); console.log(r.spent + ' ' + r.pending.length)`);
    assert.equal(out, '0 0');
  });

  it('keeps a running spend and its pending spends, and reads them back', async () => {
    const state = stateWith({ ...VAULT, spent: {} });
    await withStore(state, `store.keepRunningSpend(${JSON.stringify(INCARNATION)}, { spent: 300000n, pending: [100000n] })`);
    assert.deepEqual(vaultIn(state).spent, { [INCARNATION]: '300000' });
    assert.equal(statSync(join(state, 'agent.json')).mode & 0o777, 0o600);
    assert.deepEqual(vaultIn(state).pending, { [INCARNATION]: ['100000'] });
    const out = await withStore(state, `const r = store.runningSpend(${JSON.stringify(INCARNATION)}); console.log(r.spent + ' ' + r.pending.join(','))`);
    assert.equal(out, '300000 100000');
  });

  it('adopts a figure an older vault kept by slot, once, under the incarnation', async () => {
    const state = stateWith({ ...VAULT, spent: { 1: '250000' }, pending: { 1: ['50000'] } });
    const out = await withStore(state, `const r = store.runningSpend(${JSON.stringify(INCARNATION)}); console.log(r.spent + ' ' + r.pending.join(','))`);
    assert.equal(out, '250000 50000');
    assert.deepEqual(vaultIn(state).spent, { [INCARNATION]: '250000' });
    assert.deepEqual(vaultIn(state).pending, { [INCARNATION]: ['50000'] });
  });

  it('leaves the other grants of the vault as they were', async () => {
    const other = `${'ee'.repeat(32)}@3`;
    const state = stateWith({ ...VAULT, spent: { [other]: '9' }, pending: { [other]: ['1'] } });
    await withStore(state, `store.keepRunningSpend(${JSON.stringify(INCARNATION)}, { spent: 5n, pending: [] })`);
    assert.deepEqual(vaultIn(state).spent, { [other]: '9', [INCARNATION]: '5' });
    assert.deepEqual(vaultIn(state).pending, { [other]: ['1'], [INCARNATION]: [] });
  });
});
