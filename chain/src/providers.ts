// The midnight-js providers for the account, over one wallet. Each party keeps
// its own private-state store: the owner's coin store and the maintenance
// authority's key, and the agent's coin store, never shared.

import { httpClientProofProvider } from '@midnight-ntwrk/midnight-js-http-client-proof-provider';
import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider';
import { levelPrivateStateProvider } from '@midnight-ntwrk/midnight-js-level-private-state-provider';
import { NodeZkConfigProvider } from '@midnight-ntwrk/midnight-js-node-zk-config-provider';
import type { MidnightProvider, MidnightProviders, WalletProvider } from '@midnight-ntwrk/midnight-js-types';
import type { AccountCircuitId, AccountPrivateState } from './account.ts';
import type { ArtefactCache } from './artefacts.ts';
import { LOCALNET } from './localnet.ts';

export const PRIVATE_STATE_ID = 'account';

export type AccountProviders = MidnightProviders<AccountCircuitId, string, AccountPrivateState>;

// Where one party's providers keep and find things: its private-state store,
// and the account's proving artefacts. Those are a directory holding them all,
// laid out as compactc's output (keys/, zkir/, compiler/contract-manifest.json),
// as the repository's own build is; or a cache that fetches each file as it is
// first needed (artefacts.ts). Either way midnight-js checks every file
// against the manifest as it reads it.
// `database` is where the private-state LevelDB lives, midnight-js's default
// (midnight-level-db, under the working directory) unless the caller names one.
export type ProviderPaths = { readonly store: string; readonly artefacts: string | ArtefactCache; readonly database?: string };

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

export const accountProviders = (wallet: FeeWallet, { store, artefacts, database }: ProviderPaths): AccountProviders => {
  const zkConfigProvider = typeof artefacts === 'string' ? new NodeZkConfigProvider<AccountCircuitId>(artefacts) : artefacts.provider<AccountCircuitId>();
  return {
    privateStateProvider: levelPrivateStateProvider({
      privateStateStoreName: store,
      signingKeyStoreName: `${store}-signing-keys`,
      privateStoragePasswordProvider: () => STORE_PASSWORD,
      accountId: storeAccountOf(wallet),
      ...(database === undefined ? {} : { midnightDbName: database }),
    }),
    publicDataProvider: indexerPublicDataProvider(LOCALNET.indexer, LOCALNET.indexerWS),
    zkConfigProvider,
    proofProvider: httpClientProofProvider(LOCALNET.proofServer, zkConfigProvider),
    walletProvider: wallet,
    midnightProvider: wallet,
  };
};
