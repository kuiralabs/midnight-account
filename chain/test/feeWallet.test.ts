// The account's code over a wallet it did not build: the providers, the
// owner's session and the deploy take whoever balances and submits, and keep
// the owner's records where the caller says.
//
// The records directory is read when src/profile.ts loads, so this file names
// one before importing anything that reaches it.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { hexOf, k1PublicKey, k1SecretKey, v1PublicKey, v1SecretKey } from '@kuiralabs/midnight-account';
import { sampleSigningKey } from '@midnight-ntwrk/midnight-js-protocol/compact-runtime';
import type { MidnightProvider, WalletProvider } from '@midnight-ntwrk/midnight-js-types';
import { type MidnightWalletProvider, initializeMidnightProviders } from '@midnight-ntwrk/testkit-js';

const records = mkdtempSync(join(tmpdir(), 'bench-records-'));
const stores = mkdtempSync(join(tmpdir(), 'bench-stores-'));
process.env.MIDNIGHT_ACCOUNT_STATE_DIR = records;
delete process.env.BENCH_PROFILE;
// The private-state store is a LevelDB directory under the working directory.
process.chdir(stores);

const { STATE_DIR, ensureStateDir } = await import('../src/profile.ts');
const { PRIVATE_STATE_ID, accountProviders } = await import('../src/providers.ts');
const { OWNER_RECORD, openSessionOver } = await import('../src/session.ts');
const { JubjubDevice, K256Device } = await import('../src/device.ts');
const { bootDeviceOf, deployAccount } = await import('../scripts/deploy.ts');
const { ACCOUNT_BUILD, EMPTY_PRIVATE_STATE } = await import('../src/account.ts');
const { LOCALNET } = await import('../src/localnet.ts');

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
const PATHS = { store: 'fee-wallet-test', artefacts: ACCOUNT_BUILD };

describe('the records directory', () => {
  it('is the one MIDNIGHT_ACCOUNT_STATE_DIR names', () => {
    assert.equal(fileURLToPath(STATE_DIR), `${records}/`);
    assert.equal(fileURLToPath(OWNER_RECORD), join(records, 'owner.json'));
  });
});

describe('providers over a wallet the caller brings', () => {
  it('balance and submit through that wallet', () => {
    const wallet = feeWallet('11'.repeat(32));
    const providers = accountProviders(wallet, PATHS);
    assert.equal(providers.walletProvider, wallet);
    assert.equal(providers.midnightProvider, wallet);
  });

  it('keep a private-state store per wallet: one wallet never reads another\'s', async () => {
    const first = accountProviders(feeWallet('11'.repeat(32)), PATHS).privateStateProvider;
    first.setContractAddress(ACCOUNT);
    await first.set(PRIVATE_STATE_ID, EMPTY_PRIVATE_STATE);
    assert.deepEqual(await first.get(PRIVATE_STATE_ID), EMPTY_PRIVATE_STATE);

    const again = accountProviders(feeWallet('11'.repeat(32)), PATHS).privateStateProvider;
    again.setContractAddress(ACCOUNT);
    assert.deepEqual(await again.get(PRIVATE_STATE_ID), EMPTY_PRIVATE_STATE);

    const other = accountProviders(feeWallet('22'.repeat(32)), PATHS).privateStateProvider;
    other.setContractAddress(ACCOUNT);
    assert.equal(await other.get(PRIVATE_STATE_ID), null);
  });
});

describe('a store written before accountProviders built its own providers', () => {
  // Until then testkit-js's initializeMidnightProviders built them, and every
  // existing account's coin store and authority key were written through it.
  it('is read back: the private state and the maintenance authority\'s signing key', async () => {
    const wallet = feeWallet('33'.repeat(32));
    const paths = { store: 'written-by-testkit', artefacts: ACCOUNT_BUILD };
    const before = initializeMidnightProviders(wallet as unknown as MidnightWalletProvider, LOCALNET, {
      privateStateStoreName: paths.store,
      zkConfigPath: paths.artefacts,
    }).privateStateProvider;
    const signingKey = sampleSigningKey();
    before.setContractAddress(ACCOUNT);
    await before.set(PRIVATE_STATE_ID, EMPTY_PRIVATE_STATE);
    await before.setSigningKey(ACCOUNT, signingKey);

    const now = accountProviders(wallet, paths).privateStateProvider;
    now.setContractAddress(ACCOUNT);
    assert.deepEqual(await now.get(PRIVATE_STATE_ID), EMPTY_PRIVATE_STATE);
    assert.deepEqual(await now.getSigningKey(ACCOUNT), signingKey);
  });
});

describe('a boot device the caller brings', () => {
  it('is the device the owner\'s session rebuilds from the record, on k1', () => {
    const sk = k1SecretKey();
    const boot = bootDeviceOf('k1', hexOf(sk));
    assert.deepEqual(boot.pk, k1PublicKey(sk));
    assert.deepEqual(new K256Device(sk).pk, boot.pk);
    assert.equal(boot.sk, hexOf(sk));
  });

  it('is the device the owner\'s session rebuilds from the record, on v1', () => {
    const sk = v1SecretKey();
    const boot = bootDeviceOf('v1', sk.toString());
    assert.deepEqual(boot.pk, v1PublicKey(sk));
    assert.deepEqual(new JubjubDevice(BigInt(boot.sk)).pk, boot.pk);
  });
});

describe('with an owner record already there', () => {
  it('a session refuses a connection to another account, and a deploy refuses to replace the record', async () => {
    ensureStateDir();
    writeFileSync(OWNER_RECORD, JSON.stringify({ contractAddress: ACCOUNT, deviceArm: 'k1', deviceSk: hexOf(k1SecretKey()), bootSalt: '00'.repeat(32), encryptionSecret: '01'.repeat(32) }));

    const elsewhere = { address: 'cd'.repeat(32) } as Parameters<typeof openSessionOver>[0];
    await assert.rejects(openSessionOver(elsewhere), new RegExp(`the connection is to ${'cd'.repeat(32)}, but the owner record is for ${ACCOUNT}`));

    const providers = accountProviders(feeWallet('11'.repeat(32)), PATHS);
    await assert.rejects(deployAccount(providers, 'k1'), /owner\.json exists: deploy another account/);
  });
});
