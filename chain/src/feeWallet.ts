// A fee wallet over a wallet's connector API: mn serve through
// midnight-wallet-connector, or any wallet speaking the DApp connector API.
// The account's calls need only that it balances and submits (FeeWallet);
// the connector does both with transactions as hex, and names the wallet's
// shielded keys, so the change of a balanced call comes back to it.

import type { MidnightProvider, WalletProvider } from '@midnight-ntwrk/midnight-js-types';
import { Transaction } from '@midnightntwrk/ledger-v9';
import { midnightProviderOf, walletProviderOf } from './midnightJs.ts';
import { fromHex, hexOf } from '@kuiralabs/midnight-account';
import type { FeeWallet } from './providers.ts';

// What the fee wallet asks of the connector: three of its calls.
export type ConnectorFeeApi = {
  readonly getShieldedAddresses: () => Promise<{ readonly shieldedCoinPublicKey: string; readonly shieldedEncryptionPublicKey: string }>;
  readonly balanceUnsealedTransaction: (tx: string) => Promise<{ readonly tx: string }>;
  readonly submitTransaction: (tx: string) => Promise<unknown>;
};

// A connector may answer in either case of hex.
const bytesOfHex = (hex: string): Uint8Array => fromHex(hex.toLowerCase(), hex.length / 2);

export const feeWalletOver = async (api: ConnectorFeeApi): Promise<FeeWallet> => {
  const { shieldedCoinPublicKey, shieldedEncryptionPublicKey } = await api.getShieldedAddresses();
  const walletProvider: WalletProvider = walletProviderOf({
    getCoinPublicKey: () => shieldedCoinPublicKey,
    getEncryptionPublicKey: () => shieldedEncryptionPublicKey,
    balanceTx: async (tx) => {
      const { tx: balanced } = await api.balanceUnsealedTransaction(hexOf(tx.serialize()));
      return Transaction.deserialize('signature', 'proof', 'binding', bytesOfHex(balanced));
    },
  });
  const midnightProvider: MidnightProvider = midnightProviderOf(async (tx) => {
    await api.submitTransaction(hexOf(tx.serialize()));
    const [identifier] = tx.identifiers();
    if (identifier === undefined) throw new Error('the submitted transaction has no identifier');
    return identifier;
  });
  return {
    supportedEras: walletProvider.supportedEras,
    getCoinPublicKey: () => walletProvider.getCoinPublicKey(),
    getEncryptionPublicKey: () => walletProvider.getEncryptionPublicKey(),
    balanceTx: (...args) => walletProvider.balanceTx(...args),
    submitTx: (...args) => midnightProvider.submitTx(...args),
  };
};
