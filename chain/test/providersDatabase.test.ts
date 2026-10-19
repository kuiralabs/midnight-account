// Where the account's private state is kept: in the LevelDB directory the
// application names, wherever the process runs, and never under the working
// directory unless that is what it named.

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { EMPTY_PRIVATE_STATE } from '../src/account.ts';
import { PRIVATE_STATE_ID, accountProviders } from '../src/providers.ts';
import type { FeeWallet } from '../src/providers.ts';
import { TEST_STORE_PASSWORD, testContext } from './support.ts';

const ACCOUNT = 'ab'.repeat(32);
const made: string[] = [];
after(() => {
  for (const directory of made) rmSync(directory, { recursive: true, force: true });
});
const temporaryDirectory = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'bench-database-'));
  made.push(directory);
  return directory;
};

// Only what building the providers reads of a wallet: its coin key, which scopes the store.
const wallet = { getCoinPublicKey: () => 'c0'.repeat(32) } as unknown as FeeWallet;

describe("the account's private state", () => {
  it('is kept in the database the caller names', async () => {
    const database = join(temporaryDirectory(), 'agent-db');
    const providers = accountProviders(testContext(), wallet, { store: 'named', database, password: () => TEST_STORE_PASSWORD });
    providers.privateStateProvider.setContractAddress(ACCOUNT);
    await providers.privateStateProvider.set(PRIVATE_STATE_ID, EMPTY_PRIVATE_STATE);
    assert.ok(existsSync(database));
    assert.deepEqual(await providers.privateStateProvider.get(PRIVATE_STATE_ID), EMPTY_PRIVATE_STATE);
  });

  it('leaves the working directory alone', async () => {
    const workingDirectory = temporaryDirectory();
    const database = join(temporaryDirectory(), 'elsewhere-db');
    const started = process.cwd();
    process.chdir(workingDirectory);
    try {
      const providers = accountProviders(testContext(), wallet, { store: 'elsewhere', database, password: () => TEST_STORE_PASSWORD });
      providers.privateStateProvider.setContractAddress(ACCOUNT);
      await providers.privateStateProvider.set(PRIVATE_STATE_ID, EMPTY_PRIVATE_STATE);
      assert.ok(existsSync(database));
      assert.deepEqual(readdirSync(workingDirectory), []);
    } finally {
      process.chdir(started);
    }
  });

  it('is refused at a relative path, which would depend on the working directory', () => {
    assert.throws(() => accountProviders(testContext(), wallet, { store: 'relative', database: 'midnight-level-db', password: () => TEST_STORE_PASSWORD }), /must be an absolute path/);
  });

  it('is encrypted with the password the application gives, and read back only with it', async () => {
    const database = join(temporaryDirectory(), 'secret-db');
    const written = accountProviders(testContext(), wallet, { store: 'secret', database, password: () => TEST_STORE_PASSWORD }).privateStateProvider;
    written.setContractAddress(ACCOUNT);
    await written.set(PRIVATE_STATE_ID, EMPTY_PRIVATE_STATE);
    const other = accountProviders(testContext(), wallet, { store: 'secret', database, password: () => 'Wb3%nK8&pX5*hJ1!' }).privateStateProvider;
    other.setContractAddress(ACCOUNT);
    await assert.rejects(other.get(PRIVATE_STATE_ID));
  });
});
