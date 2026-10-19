// The midnight-js providers for the account, over one wallet. Each party keeps
// its own private-state store: the owner's coin store and the maintenance
// authority's key, and the agent's coin store, never shared.

import { httpClientProofProvider } from '@midnight-ntwrk/midnight-js-http-client-proof-provider';
import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider';
import { levelPrivateStateProvider } from '@midnight-ntwrk/midnight-js-level-private-state-provider';
import { NodeZkConfigProvider } from '@midnight-ntwrk/midnight-js-node-zk-config-provider';
import type { MidnightProvider, MidnightProviders, WalletProvider } from '@midnight-ntwrk/midnight-js-types';
import type { AccountCircuitId, AccountPrivateState } from './account.ts';
import type { AccountContext } from './context.ts';

export const PRIVATE_STATE_ID = 'account';

export type AccountProviders = MidnightProviders<AccountCircuitId, string, AccountPrivateState>;

// Where one party keeps its private state: the LevelDB directory midnight-js
// keeps it in, and the store's name within it. The application always names
// both; nothing lands under the working directory by default. The proving
// artefacts come from the context, and midnight-js checks every file against
// the build's manifest as it reads it.
export type PrivateStateLocation = { readonly database: string; readonly store: string };

// Whoever balances a transaction, pays its fees and submits it. The testkit's
// wallet over a genesis seed is one; any wallet that offers midnight-js's two
// provider interfaces is another (one behind a DApp connector, say), so the
// account's code runs unchanged whoever pays.
export type FeeWallet = WalletProvider & MidnightProvider;

// The password the store was first encrypted with, by testkit-js's
// initializeMidnightProviders. It must not change: an account's coin store and
// its maintenance authority's key are read back with it.
const STORE_PASSWORD = 'Answer to the Ultimate Question of Life, the Universe, and Everything!';

// The store is scoped to the wallet, by its coin public key, exactly as
// testkit-js scopes it (the bytes of the key's hex text), so stores written
// before this function existed are still found.
const storeAccountOf = (wallet: FeeWallet): string => Buffer.from(wallet.getCoinPublicKey()).toString('hex');

export const accountProviders = ({ network, artefacts }: AccountContext, wallet: FeeWallet, { database, store }: PrivateStateLocation): AccountProviders => {
  const zkConfigProvider = typeof artefacts === 'string' ? new NodeZkConfigProvider<AccountCircuitId>(artefacts) : artefacts.provider<AccountCircuitId>();
  return {
    privateStateProvider: levelPrivateStateProvider({
      privateStateStoreName: store,
      signingKeyStoreName: `${store}-signing-keys`,
      privateStoragePasswordProvider: () => STORE_PASSWORD,
      accountId: storeAccountOf(wallet),
      midnightDbName: database,
    }),
    publicDataProvider: indexerPublicDataProvider(network.indexer, network.indexerWS),
    zkConfigProvider,
    proofProvider: httpClientProofProvider(network.proofServer, zkConfigProvider),
    walletProvider: wallet,
    midnightProvider: wallet,
  };
};
