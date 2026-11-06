// The midnight-js providers for the account, over one wallet. Each party keeps
// its own private-state store: the owner's coin store and the maintenance
// authority's key, and the agent's coin store, never shared.

import { httpClientProofProvider } from '@midnight-ntwrk/midnight-js-http-client-proof-provider';
import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider';
import { levelPrivateStateProvider } from '@midnight-ntwrk/midnight-js-level-private-state-provider';
import type { MidnightProvider, MidnightProviders, WalletProvider } from '@midnight-ntwrk/midnight-js-types';
import type { AccountCircuitId, AccountPrivateState } from './account.ts';
import { hexOf, utf8Bytes } from '@kuiralabs/midnight-account';
import type { AccountContext } from './context.ts';
import { midnightConfigOf, privateStatesOf } from './midnightJs.ts';

export const PRIVATE_STATE_ID = 'account';

export type AccountProviders = MidnightProviders<AccountCircuitId, string, AccountPrivateState>;

// Where one party keeps its private state: the database midnight-js keeps it
// in (on Node a LevelDB directory, an absolute path; in a browser an
// IndexedDB database's name), the store's name within it, and the
// password the store is encrypted with, which midnight-js holds to its
// strength policy. The application names all three: nothing lands under the
// working directory, and no password is the SDK's. The proving artefacts come
// from the context, and midnight-js checks every file against the build's
// manifest as it reads it.
export type PrivateStateLocation = { readonly database: string; readonly store: string; readonly password: () => string | Promise<string> };

// Whoever balances a transaction, pays its fees and submits it. The testkit's
// wallet over a genesis seed is one; any wallet that offers midnight-js's two
// provider interfaces is another (one behind a DApp connector, say), so the
// account's code runs unchanged whoever pays.
export type FeeWallet = WalletProvider & MidnightProvider;

// The store is scoped to the wallet, by its coin public key, exactly as
// testkit-js scoped it before 5.0.0 (the bytes of the key's hex text), so
// stores written before this function existed are still found.
const storeAccountOf = (wallet: Pick<FeeWallet, 'getCoinPublicKey'>): string => hexOf(utf8Bytes(wallet.getCoinPublicKey()));

// The account's private state at `location`, scoped to the wallet's coin key:
// the one place its stores are named.
const privateStateAt = (context: Pick<AccountContext, 'checkDatabase'>, wallet: Pick<FeeWallet, 'getCoinPublicKey'>, { database, store, password }: PrivateStateLocation) => {
  context.checkDatabase(database);
  return levelPrivateStateProvider<typeof PRIVATE_STATE_ID, AccountPrivateState>({
    privateStateStoreName: store,
    signingKeyStoreName: `${store}-signing-keys`,
    privateStoragePasswordProvider: password,
    accountId: storeAccountOf(wallet),
    midnightDbName: database,
  });
};

export const accountProviders = (context: AccountContext, wallet: FeeWallet, location: PrivateStateLocation): AccountProviders => {
  const { network, keys } = context;
  const privateStateProvider = privateStateAt(context, wallet, location);
  const zkConfigProvider = keys.provider<AccountCircuitId>();
  return {
    privateStateProvider,
    publicDataProvider: indexerPublicDataProvider({ queryURL: network.indexer, subscriptionURL: network.indexerWS }),
    zkConfigProvider,
    proofProvider: httpClientProofProvider(network.proofServer, zkConfigProvider),
    walletProvider: wallet,
    midnightProvider: wallet,
    config: midnightConfigOf(network.networkId),
  };
};

// What moving the private state to another password did: how many entries
// each store moved, and whether nothing was left under the old password (an
// empty store moves nothing under either).
export type PrivateStatePasswordChange = { readonly alreadyMoved: boolean; readonly privateStates: number; readonly signingKeys: number };

// midnight-js refuses a rotation from a password that does not open the store
// with this message, and has no type for it.
const OLD_PASSWORD_REFUSED = /Old password is incorrect/;

// Moves the account's private state at `location`, under `location.password`,
// to `newPassword`: the private states of the contract at `contractAddress`
// (on the beta line, which rotates one contract's; 5.0.0 rotates every
// contract's in the store) and the signing keys beside them, each store in one batch, so each is under
// the old password or the new one, never part of each. A store already under
// the new password is left as it is, so a move interrupted between the two
// stores is finished by running it again. A store under neither is refused.
// The database is checked by `context`'s check: nodeContext.ts gives Node's.
export const changePrivateStatePasswordWith = async (
  context: Pick<AccountContext, 'checkDatabase'>,
  wallet: Pick<FeeWallet, 'getCoinPublicKey'>,
  contractAddress: string,
  location: PrivateStateLocation,
  newPassword: () => string | Promise<string>,
): Promise<PrivateStatePasswordChange> => {
  const provider = privateStateAt(context, wallet, location);
  privateStatesOf(provider, contractAddress);
  const move = async (rotate: typeof provider.changePassword): Promise<number | undefined> => {
    try {
      return (await rotate(location.password, newPassword)).entriesMigrated;
    } catch (error) {
      if (!(error instanceof Error) || !OLD_PASSWORD_REFUSED.test(error.message)) throw error;
      // Not under the old password: it must be under the new one already.
      await rotate(newPassword, newPassword);
      return undefined;
    }
  };
  const privateStates = await move((from, to) => provider.changePassword(from, to));
  const signingKeys = await move((from, to) => provider.changeSigningKeysPassword(from, to));
  return { alreadyMoved: (privateStates ?? 0) + (signingKeys ?? 0) === 0, privateStates: privateStates ?? 0, signingKeys: signingKeys ?? 0 };
};

