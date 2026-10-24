// An account's private state moved from one password to another: read back
// under the new password and no longer under the old; done a second time, it
// moves nothing and refuses nothing; and from a password it was never under,
// it is refused with the store untouched.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { EMPTY_PRIVATE_STATE } from '../src/account.ts';
import { PRIVATE_STATE_ID, accountProviders } from '../src/providers.ts';
import { changePrivateStatePassword } from '../src/nodeContext.ts';
import type { FeeWallet, PrivateStateLocation } from '../src/providers.ts';
import { TEST_STORE_PASSWORD, testContext } from './support.ts';

const ACCOUNT = 'ab'.repeat(32);
const NEW_PASSWORD = 'Kx7#vQ2-mN9!rT4_wZ8@pL3^';
const made: string[] = [];
after(() => {
  for (const directory of made) rmSync(directory, { recursive: true, force: true });
});

// Only what the providers read of a wallet: its coin key, which scopes the store.
const wallet = { getCoinPublicKey: () => 'c0'.repeat(32) } as unknown as FeeWallet;

const storeUnder = async (password: string): Promise<Omit<PrivateStateLocation, 'password'>> => {
  const directory = mkdtempSync(join(tmpdir(), 'account-password-'));
  made.push(directory);
  const location = { store: 'account', database: join(directory, 'db') };
  const providers = accountProviders(testContext(), wallet, { ...location, password: () => password });
  providers.privateStateProvider.setContractAddress(ACCOUNT);
  await providers.privateStateProvider.set(PRIVATE_STATE_ID, EMPTY_PRIVATE_STATE);
  return location;
};

const readUnder = async (location: Omit<PrivateStateLocation, 'password'>, password: string): Promise<unknown> => {
  const providers = accountProviders(testContext(), wallet, { ...location, password: () => password });
  providers.privateStateProvider.setContractAddress(ACCOUNT);
  return providers.privateStateProvider.get(PRIVATE_STATE_ID);
};

describe("an account's private state, moved to another password", () => {
  it('is read under the new password, and no longer under the old', async () => {
    const location = await storeUnder(TEST_STORE_PASSWORD);
    const moved = await changePrivateStatePassword(wallet, ACCOUNT, { ...location, password: () => TEST_STORE_PASSWORD }, () => NEW_PASSWORD);
    assert.equal(moved.alreadyMoved, false);
    assert.deepEqual(await readUnder(location, NEW_PASSWORD), EMPTY_PRIVATE_STATE);
    await assert.rejects(readUnder(location, TEST_STORE_PASSWORD));
  });

  it('moves nothing, and refuses nothing, when it is under the new password already', async () => {
    const location = await storeUnder(TEST_STORE_PASSWORD);
    await changePrivateStatePassword(wallet, ACCOUNT, { ...location, password: () => TEST_STORE_PASSWORD }, () => NEW_PASSWORD);
    const again = await changePrivateStatePassword(wallet, ACCOUNT, { ...location, password: () => TEST_STORE_PASSWORD }, () => NEW_PASSWORD);
    assert.equal(again.alreadyMoved, true);
    assert.deepEqual(await readUnder(location, NEW_PASSWORD), EMPTY_PRIVATE_STATE);
  });

  it('is refused from a password it was never under, the store untouched', async () => {
    const location = await storeUnder(TEST_STORE_PASSWORD);
    await assert.rejects(changePrivateStatePassword(wallet, ACCOUNT, { ...location, password: () => 'Wr0ng-Passw0rd-But!Valid' }, () => NEW_PASSWORD), /password/i);
    assert.deepEqual(await readUnder(location, TEST_STORE_PASSWORD), EMPTY_PRIVATE_STATE);
  });
});
