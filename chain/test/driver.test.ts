// The module an outside caller drives the owner's side through. These run it
// with no chain: a wallet that is never asked to pay, an indexer that is a
// small HTTP server answering "no contract there", and a proof server that is
// not there at all, so a deploy fails before anything could be submitted.
//
// The endpoints and the records directory are read when the application
// side's modules load (app/localnet.ts, app/profile.ts), so this file names
// them before importing anything that reaches them.

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { hexOf, k1SecretKey } from '@kuiralabs/midnight-account';
import type { MidnightProvider, WalletProvider } from '@midnight-ntwrk/midnight-js-types';

// An indexer that knows of no contract at any address.
const indexer: Server = createServer((_, response) => {
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify({ data: { contractAction: null } }));
});
await new Promise<void>((resolve) => indexer.listen(0, '127.0.0.1', resolve));
const indexerPort = (indexer.address() as AddressInfo).port;

const records = mkdtempSync(join(tmpdir(), 'driver-records-'));
const stores = mkdtempSync(join(tmpdir(), 'driver-stores-'));
process.env.MIDNIGHT_ACCOUNT_STATE_DIR = records;
process.env.MIDNIGHT_ACCOUNT_INDEXER_URL = `http://127.0.0.1:${indexerPort}/api/v4/graphql`;
// Nothing listens on port 9: proving fails, which is before a deploy is balanced or submitted.
process.env.MIDNIGHT_ACCOUNT_PROOF_SERVER_URL = 'http://127.0.0.1:9';
process.env.MIDNIGHT_ACCOUNT_NODE_URL = 'http://127.0.0.1:9';
delete process.env.BENCH_PROFILE;
process.chdir(stores);

const { DRIVER_VERSION, accountOnRecord, deployOver, unlandedDeploy } = await import('../driver.ts');
const { DEPLOY_TTL_MS } = await import('../src/deploy.ts');
const { LOCALNET } = await import('../app/localnet.ts');
const OWNER_RECORD = join(records, 'owner.json');

after(async () => {
  await new Promise((resolve) => indexer.close(resolve));
  rmSync(records, { recursive: true, force: true });
  rmSync(stores, { recursive: true, force: true });
});

// A wallet that records what it is asked: it must never be asked to submit.
const idleWallet = () => {
  const asked: string[] = [];
  const wallet: WalletProvider & MidnightProvider = {
    supportedEras: ['v9'],
    getCoinPublicKey: () => '11'.repeat(32) as ReturnType<WalletProvider['getCoinPublicKey']>,
    getEncryptionPublicKey: () => 'ee'.repeat(32) as ReturnType<WalletProvider['getEncryptionPublicKey']>,
    balanceTx: () => (asked.push('balance'), Promise.reject(new Error('this wallet balances nothing'))),
    submitTx: () => (asked.push('submit'), Promise.reject(new Error('this wallet submits nothing'))),
  };
  return { wallet, asked };
};

const setAsideRecords = (): string[] => readdirSync(records).filter((name) => name.startsWith('owner.unlanded-'));
const clearRecords = (): void => {
  for (const name of readdirSync(records)) rmSync(join(records, name), { recursive: true, force: true });
};
const ACCOUNT = 'ab'.repeat(32);
const writeRecord = (ageMs: number): void => {
  writeFileSync(OWNER_RECORD, JSON.stringify({ contractAddress: ACCOUNT, deviceArm: 'k1', deviceSk: hexOf(k1SecretKey()), bootSalt: '00'.repeat(32), encryptionSecret: '01'.repeat(32) }));
  const when = new Date(Date.now() - ageMs);
  utimesSync(OWNER_RECORD, when, when);
};

describe('the endpoints a caller names', () => {
  it('are used as given, with their WebSocket forms', () => {
    assert.equal(LOCALNET.indexer, `http://127.0.0.1:${indexerPort}/api/v4/graphql`);
    assert.equal(LOCALNET.indexerWS, `ws://127.0.0.1:${indexerPort}/api/v4/graphql/ws`);
    assert.equal(LOCALNET.node, 'http://127.0.0.1:9');
    assert.equal(LOCALNET.nodeWS, 'ws://127.0.0.1:9');
    assert.equal(LOCALNET.proofServer, 'http://127.0.0.1:9');
  });
});

describe('a record whose account is not on chain', () => {
  const started = 1_790_000_000_000;

  it('may still land while its deploy transaction is valid, and a margin', () => {
    assert.deepEqual(unlandedDeploy(started, started), { kind: 'may-still-land', until: new Date(started + DEPLOY_TTL_MS + 5 * 60 * 1000) });
    assert.equal(unlandedDeploy(started, started + DEPLOY_TTL_MS).kind, 'may-still-land');
  });

  it('never landed once that has passed', () => {
    assert.deepEqual(unlandedDeploy(started, started + DEPLOY_TTL_MS + 5 * 60 * 1000), { kind: 'never-landed' });
  });
});

describe('deployOver', () => {
  before(clearRecords);

  it('has a version a caller can check', () => {
    assert.equal(DRIVER_VERSION, 4);
  });

  it('moves the record aside at once when the deploy failed before anything was submitted, keeping the key', async () => {
    clearRecords();
    const { wallet, asked } = idleWallet();
    const deviceSk = hexOf(k1SecretKey());

    await assert.rejects(deployOver(wallet, deviceSk));

    assert.deepEqual(asked.filter((what) => what === 'submit'), []);
    assert.equal(accountOnRecord(), undefined);
    const [kept] = setAsideRecords();
    assert.ok(kept !== undefined);
    assert.equal(JSON.parse(readFileSync(join(records, kept), 'utf8')).deviceSk, deviceSk);
  });

  it('refuses to deploy over a record whose deploy may still land, and leaves it', async () => {
    clearRecords();
    writeRecord(10 * 60 * 1000);
    const { wallet, asked } = idleWallet();

    await assert.rejects(deployOver(wallet), new RegExp(`a deploy of ${ACCOUNT} was started and has not landed; its transaction can land until`));

    assert.deepEqual(asked, []);
    assert.deepEqual(accountOnRecord(), { address: ACCOUNT, arm: 'k1' });
    assert.deepEqual(setAsideRecords(), []);
  });

  it('reads no device secret it is given for an account already on record', async () => {
    clearRecords();
    writeRecord(10 * 60 * 1000);
    const { wallet } = idleWallet();

    await assert.rejects(deployOver(wallet, 'not a secret'), new RegExp(`a deploy of ${ACCOUNT} was started and has not landed`));
  });

  it('moves aside a record whose deploy can no longer land, then deploys anew', async () => {
    clearRecords();
    writeRecord(2 * 60 * 60 * 1000);
    const { wallet } = idleWallet();

    // The new deploy fails for want of a proof server, after the old record is out of the way.
    await assert.rejects(deployOver(wallet));

    assert.equal(existsSync(OWNER_RECORD), false);
    const kept = setAsideRecords().map((name) => JSON.parse(readFileSync(join(records, name), 'utf8')).contractAddress);
    assert.ok(kept.includes(ACCOUNT));
  });
});
