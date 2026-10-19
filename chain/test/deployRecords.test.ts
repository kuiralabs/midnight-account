// What the deploy makes of records whose account is not on chain: their age
// is judged by the clock that stamped them, the system's, whatever clock the
// application acts by, and a store that cannot say when it wrote them is
// refused rather than taken as written now. An indexer that knows no
// contract stands in for the chain; nothing is ever submitted.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { MidnightProvider, WalletProvider } from '@midnight-ntwrk/midnight-js-types';
import { DeployInFlightError, UnknownRecordAgeError, deployOwnerAccount } from '../src/deploy.ts';
import { freshOwnerDevice } from '../src/device.ts';
import { directoryOwnerStore } from '../src/directoryStore.ts';
import type { OwnerStore } from '../src/ownerStore.ts';
import { TEST_STORE_PASSWORD, testContext } from './support.ts';

const indexer: Server = createServer((_, response) => {
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify({ data: { contractAction: null } }));
});
await new Promise<void>((resolve) => indexer.listen(0, '127.0.0.1', resolve));
const indexerUrl = `http://127.0.0.1:${(indexer.address() as AddressInfo).port}/api/v4/graphql`;

const made: string[] = [];
after(async () => {
  await new Promise((resolve) => indexer.close(resolve));
  for (const directory of made) rmSync(directory, { recursive: true, force: true });
});
const freshDirectory = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'deploy-records-'));
  made.push(directory);
  return directory;
};

const ACCOUNT = 'ab'.repeat(32);
const RECORDS = { contractAddress: ACCOUNT, bootSalt: '00'.repeat(32), encryptionSecret: '01'.repeat(32) };

const idleWallet: WalletProvider & MidnightProvider = {
  supportedEras: ['v9'],
  getCoinPublicKey: () => '11'.repeat(32) as ReturnType<WalletProvider['getCoinPublicKey']>,
  getEncryptionPublicKey: () => 'ee'.repeat(32) as ReturnType<WalletProvider['getEncryptionPublicKey']>,
  balanceTx: () => Promise.reject(new Error('this wallet balances nothing')),
  submitTx: () => Promise.reject(new Error('this wallet submits nothing')),
};

const deployWith = (store: OwnerStore, clock?: () => Date) => {
  const directory = freshDirectory();
  return deployOwnerAccount(testContext({ indexer: indexerUrl }, clock === undefined ? {} : { clock }), idleWallet, store, { database: join(directory, 'db'), store: 'deploy-records', password: () => TEST_STORE_PASSWORD }, () =>
    freshOwnerDevice('k1'),
  );
};

describe('records whose account is not on chain', () => {
  it('written ten minutes ago may still land, even by an application clock two hours ahead', async () => {
    const directory = freshDirectory();
    const store = directoryOwnerStore(directory);
    store.writeOwner(RECORDS);
    const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
    utimesSync(join(directory, 'owner.json'), tenMinutesAgo, tenMinutesAgo);
    await assert.rejects(deployWith(store, () => new Date(Date.now() + 2 * 60 * 60 * 1000)), DeployInFlightError);
    assert.deepEqual(store.readOwner(), RECORDS);
  });

  it('are refused when the store cannot say when it wrote them', async () => {
    const directory = freshDirectory();
    const store: OwnerStore = { ...directoryOwnerStore(directory), ownerWrittenAt: () => undefined };
    store.writeOwner(RECORDS);
    await assert.rejects(deployWith(store), UnknownRecordAgeError);
    assert.deepEqual(store.readOwner(), RECORDS);
  });
});
