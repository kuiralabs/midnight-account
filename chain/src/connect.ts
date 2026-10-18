// One party's connection to the deployed account: its fee-paying wallet, its
// providers and private-state store, the found contract, and reads of the
// account's public state.

import { findDeployedContract } from '@midnight-ntwrk/midnight-js-contracts';
import type { EncPublicKey } from '@midnight-ntwrk/midnight-js-protocol/ledger';
import { type Bytes32, fromHex } from '@kuiralabs/midnight-account';
import { MidnightBech32m, ShieldedAddress as Bech32ShieldedAddress } from '@midnightntwrk/wallet-sdk/address-format';
import { type Ledger, ledger } from '../managed/Account/contract/index.js';
import { EMPTY_PRIVATE_STATE, compiledAccount } from './account.ts';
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

// A shielded address as wallets write it (`mn_shield-addr_<network>1…`), for
// a payment on `networkId`; an address for another network is refused.
export const parseShieldedAddress = (address: string, networkId: string): ShieldedAddress => {
  const decoded = MidnightBech32m.parse(address).decode(Bech32ShieldedAddress, networkId);
  return { coinPublicKey: fromHex(decoded.coinPublicKeyString(), 32), encryptionPublicKey: decoded.encryptionPublicKeyString() };
};
