// The midnight-js providers for the account, over one wallet. Each party keeps
// its own private-state store: the owner's coin store and the maintenance
// authority's key, and the agent's coin store, never shared.

import type { MidnightProviders } from '@midnight-ntwrk/midnight-js-types';
import { type MidnightWalletProvider, initializeMidnightProviders } from '@midnight-ntwrk/testkit-js';
import type { AccountCircuitId, AccountPrivateState } from './account.ts';
import { LOCALNET } from './localnet.ts';

export const PRIVATE_STATE_ID = 'account';

export type AccountProviders = MidnightProviders<AccountCircuitId, string, AccountPrivateState>;

// Where one party's providers keep and find things: its private-state store,
// and the directory of the account's proving artefacts, laid out as compactc's
// output (keys/, zkir/, compiler/contract-manifest.json), which midnight-js
// checks every file against as it reads it.
export type ProviderPaths = { readonly store: string; readonly artefacts: string };

export const accountProviders = (wallet: MidnightWalletProvider, { store, artefacts }: ProviderPaths): AccountProviders =>
  initializeMidnightProviders<AccountCircuitId, AccountPrivateState>(wallet, LOCALNET, {
    privateStateStoreName: store,
    zkConfigPath: artefacts,
  });
