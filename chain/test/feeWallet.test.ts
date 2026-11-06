// The account's code over a wallet it did not build: the providers, the
// owner's session and the deploy take whoever balances and submits, and keep
// the owner's records in the store the application gives.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { after, describe, it } from 'node:test';
import { hexOf, k1PublicKey, k1SecretKey, v1PublicKey, v1SecretKey } from '@kuiralabs/midnight-account';
import { sampleSigningKey } from '@midnight-ntwrk/compact-runtime';
import type { MidnightProvider, WalletProvider } from '@midnight-ntwrk/midnight-js-types';
import { levelPrivateStateProvider } from '@midnight-ntwrk/midnight-js-level-private-state-provider';
import { EMPTY_PRIVATE_STATE } from '../src/account.ts';
import { AccountOnRecordError, deployAccount } from '../src/deploy.ts';
import { JubjubDevice, K256Device, freshOwnerDevice, ownerDeviceFromSecret } from '../src/device.ts';
import { freshGrantee, granteeFromSecret } from '../src/grantee.ts';
import { directoryOwnerStore } from '../src/directoryStore.ts';
import { PRIVATE_STATE_ID, accountProviders } from '../src/providers.ts';
import { openSessionOver } from '../src/session.ts';
import { TEST_STORE_PASSWORD, testContext } from './support.ts';
import { privateStatesOf } from '../src/midnightJs.ts';

const records = mkdtempSync(join(tmpdir(), 'bench-records-'));
const stores = mkdtempSync(join(tmpdir(), 'bench-stores-'));
// testkit-js's providers keep private state in midnight-js's default
// database under the working directory, which is where every store written
// before accountProviders existed is; the SDK's providers are told it.
process.chdir(stores);
const database = join(stores, 'midnight-level-db');

after(() => {
  rmSync(records, { recursive: true, force: true });
  rmSync(stores, { recursive: true, force: true });
});

// A wallet that is not the testkit's: only midnight-js's two interfaces.
const feeWallet = (coinPublicKey: string): WalletProvider & MidnightProvider => ({
  supportedEras: ['v9'],
  getCoinPublicKey: () => coinPublicKey as ReturnType<WalletProvider['getCoinPublicKey']>,
  getEncryptionPublicKey: () => 'ee'.repeat(32) as ReturnType<WalletProvider['getEncryptionPublicKey']>,
  balanceTx: () => Promise.reject(new Error('this wallet balances nothing')),
  submitTx: () => Promise.reject(new Error('this wallet submits nothing')),
});

const ACCOUNT = 'ab'.repeat(32);
const LOCATION = { database, store: 'fee-wallet-test', password: () => TEST_STORE_PASSWORD };
// The password testkit-js encrypted every store with before accountProviders
// existed, public in its source: such a store is read back with it.
const TESTKIT_STORE_PASSWORD = 'Answer to the Ultimate Question of Life, the Universe, and Everything!';
const context = testContext();

describe('providers over a wallet the caller brings', () => {
  it('balance and submit through that wallet', () => {
    const wallet = feeWallet('11'.repeat(32));
    const providers = accountProviders(context, wallet, LOCATION);
    assert.equal(providers.walletProvider, wallet);
    assert.equal(providers.midnightProvider, wallet);
  });

  it('keep a private-state store per wallet: one wallet never reads another\'s', async () => {
    const first = accountProviders(context, feeWallet('11'.repeat(32)), LOCATION).privateStateProvider;
    await privateStatesOf(first, ACCOUNT).set(PRIVATE_STATE_ID, EMPTY_PRIVATE_STATE);
    assert.deepEqual(await privateStatesOf(first, ACCOUNT).get(PRIVATE_STATE_ID), EMPTY_PRIVATE_STATE);

    const again = accountProviders(context, feeWallet('11'.repeat(32)), LOCATION).privateStateProvider;
    assert.deepEqual(await privateStatesOf(again, ACCOUNT).get(PRIVATE_STATE_ID), EMPTY_PRIVATE_STATE);

    const other = accountProviders(context, feeWallet('22'.repeat(32)), LOCATION).privateStateProvider;
    assert.equal(await privateStatesOf(other, ACCOUNT).get(PRIVATE_STATE_ID), null);
  });
});

describe('a store written before accountProviders built its own providers', () => {
  // Until then testkit-js's initializeMidnightProviders built them, and every
  // existing account's coin store and authority key were written through it:
  // a level store named for the contract configuration's store, under
  // midnight-js's default database in the working directory, scoped by the
  // hex of the coin key's text and encrypted with testkit's password. The
  // store is written here exactly so, since testkit-js 5.0.0 scopes its
  // stores by the coin key itself.
  it('is read back: the private state and the maintenance authority\'s signing key', async () => {
    const wallet = feeWallet('33'.repeat(32));
    const location = { database, store: 'written-by-testkit', password: () => TESTKIT_STORE_PASSWORD };
    const before = levelPrivateStateProvider<typeof PRIVATE_STATE_ID, typeof EMPTY_PRIVATE_STATE>({
      privateStateStoreName: location.store,
      signingKeyStoreName: `${location.store}-signing-keys`,
      privateStoragePasswordProvider: () => TESTKIT_STORE_PASSWORD,
      accountId: Buffer.from(wallet.getCoinPublicKey()).toString('hex'),
    });
    const signingKey = sampleSigningKey();
    await privateStatesOf(before, ACCOUNT).set(PRIVATE_STATE_ID, EMPTY_PRIVATE_STATE);
    await before.setSigningKey(ACCOUNT, signingKey);

    const now = accountProviders(context, wallet, location).privateStateProvider;
    assert.deepEqual(await privateStatesOf(now, ACCOUNT).get(PRIVATE_STATE_ID), EMPTY_PRIVATE_STATE);
    assert.deepEqual(await now.getSigningKey(ACCOUNT), signingKey);
  });
});

// Everything an object holds in its properties, enumerable or not, with
// bytes as hex and big integers as decimals: where a secret held as a
// property would show.
const heldText = (value: object): string =>
  JSON.stringify(Object.fromEntries(Object.getOwnPropertyNames(value).map((name) => [name, (value as Record<string, unknown>)[name]])), (_, held) =>
    held instanceof Uint8Array ? hexOf(held) : typeof held === 'bigint' ? held.toString() : held,
  );

describe('an owner device of a secret the caller holds', () => {
  it('is the device of that secret, and gives it back in the same form, on k1', () => {
    const sk = k1SecretKey();
    const device = ownerDeviceFromSecret('k1', hexOf(sk));
    assert.ok(device instanceof K256Device);
    assert.deepEqual(device.pk, k1PublicKey(sk));
    assert.equal(device.secretText(), hexOf(sk));
  });

  it('is the device of that secret, and gives it back in the same form, on v1', () => {
    const sk = v1SecretKey();
    const device = ownerDeviceFromSecret('v1', sk.toString());
    assert.ok(device instanceof JubjubDevice);
    assert.deepEqual(device.pk, v1PublicKey(sk));
    assert.equal(device.secretText(), sk.toString());
  });

  it('never shows its secret when printed or serialised', () => {
    for (const device of [freshOwnerDevice('k1'), freshOwnerDevice('v1')]) {
      const secret = device.secretText();
      assert.ok(!heldText(device).includes(secret));
      assert.ok(!inspect(device, { depth: 8, showHidden: true }).includes(secret));
    }
  });
});

describe('a grantee of a secret the caller holds', () => {
  it('never shows its secret when printed or serialised, and gives it back in the same form', () => {
    for (const arm of ['k1', 'v1'] as const) {
      const grantee = freshGrantee(arm);
      const secret = grantee.secretText();
      assert.deepEqual(granteeFromSecret(arm, secret).key, grantee.key);
      assert.ok(!heldText(grantee).includes(secret));
      assert.ok(!inspect(grantee, { depth: 8, showHidden: true }).includes(secret));
    }
  });
});

describe('with an owner record already there', () => {
  it('a session refuses a connection to another account, and a deploy refuses to replace the record', async () => {
    const store = directoryOwnerStore(records);
    store.writeOwner({ contractAddress: ACCOUNT, bootSalt: '00'.repeat(32), encryptionSecret: '01'.repeat(32) });

    const elsewhere = { address: 'cd'.repeat(32) } as Parameters<typeof openSessionOver>[0];
    await assert.rejects(openSessionOver(elsewhere, store, freshOwnerDevice('k1')), new RegExp(`the connection is to ${'cd'.repeat(32)}, but the owner record is for ${ACCOUNT}`));

    const providers = accountProviders(context, feeWallet('11'.repeat(32)), LOCATION);
    await assert.rejects(deployAccount(context, providers, store, freshOwnerDevice('k1')), AccountOnRecordError);
  });
});
