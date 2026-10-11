// One party's connection to the deployed account: its fee-paying wallet, its
// providers and private-state store, the found contract, and reads of the
// account's public state.

import { findDeployedContract } from '@midnight-ntwrk/midnight-js-contracts';
import { type EncPublicKey, ZswapSecretKeys } from '@midnight-ntwrk/midnight-js-protocol/ledger';
import { MidnightWalletProvider, createDefaultTestLogger, getShieldedSeed } from '@midnight-ntwrk/testkit-js';
import { type Bytes32, fromHex } from '@kuiralabs/midnight-account';
import { type Ledger, ledger } from '../managed/Account/contract/index.js';
import { EMPTY_PRIVATE_STATE, compiledAccount } from './account.ts';
import { LOCALNET } from './localnet.ts';
import { type FeeWallet, PRIVATE_STATE_ID, type ProviderPaths, accountProviders } from './providers.ts';

export type Connection = Awaited<ReturnType<typeof connectOver>>;

// A connection over a wallet the caller brings and will close: the account's
// calls need only that it balances and submits (FeeWallet).
export const connectOver = async (address: string, wallet: FeeWallet, paths: ProviderPaths, close: () => Promise<void>) => {
  const providers = accountProviders(wallet, paths);
  providers.privateStateProvider.setContractAddress(address);
  // The coin store is rebuilt from chain by every walk, so each session starts
  // it empty rather than trusting what an earlier one left.
  const account = await findDeployedContract(providers, {
    compiledContract: compiledAccount,
    contractAddress: address,
    privateStateId: PRIVATE_STATE_ID,
    initialPrivateState: EMPTY_PRIVATE_STATE,
  });
  const self: Bytes32 = fromHex(address, 32);
  const readLedger = async (): Promise<Ledger> => {
    const state = await providers.publicDataProvider.queryContractState(address);
    if (state === null) throw new Error(`no contract at ${address}`);
    return ledger(state.data);
  };
  return { address, providers, account, self, readLedger, close };
};

// A connection over the testkit wallet of a seed, which it starts and stops.
// The scripts that move the wallet's own funds reach it as `wallet`.
export const connect = async (address: string, walletSeed: string, paths: ProviderPaths) => {
  const wallet = await MidnightWalletProvider.build(createDefaultTestLogger(), LOCALNET, walletSeed);
  await wallet.start(true);
  return { ...(await connectOver(address, wallet, paths, (): Promise<void> => wallet.stop())), wallet };
};

// Times one on-chain step and reports it.
export const timed = async <T>(label: string, run: () => Promise<T>): Promise<T> => {
  const startedAt = Date.now();
  const result = await run();
  console.log(`${label}: ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
  return result;
};

// A shielded address: the coin public key a coin is owned by, and the
// encryption public key its output is encrypted to so the recipient's wallet
// finds it. A payment to anyone but the payer's own wallet needs both.
export type ShieldedAddress = { readonly coinPublicKey: Bytes32; readonly encryptionPublicKey: EncPublicKey };

// A wallet seed's shielded address, derived as the wallet derives it (the
// Zswap role of account 0, key 0), without syncing that wallet.
export const shieldedAddressOf = (walletSeed: string): ShieldedAddress => {
  const keys = ZswapSecretKeys.fromSeed(getShieldedSeed(walletSeed));
  return { coinPublicKey: fromHex(keys.coinPublicKey, 32), encryptionPublicKey: keys.encryptionPublicKey };
};
