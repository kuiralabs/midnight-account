// The midnight-js providers for the account, over one wallet. Each party keeps
// its own private-state store: the owner's coin store and the maintenance
// authority's key, and the agent's coin store, never shared.

import type { MidnightProviders } from '@midnight-ntwrk/midnight-js-types';
import { type MidnightWalletProvider, initializeMidnightProviders } from '@midnight-ntwrk/testkit-js';
import { ACCOUNT_ARTEFACTS, type AccountCircuitId, type AccountPrivateState } from './account.ts';
import { LOCALNET } from './localnet.ts';
import { profileStore } from './profile.ts';

export const PRIVATE_STATE_ID = 'account';
export const OWNER_STORE = profileStore('midnight-bench-account');
export const AGENT_STORE = profileStore('midnight-bench-agent');

export type AccountProviders = MidnightProviders<AccountCircuitId, string, AccountPrivateState>;

export const accountProviders = (wallet: MidnightWalletProvider, store: string): AccountProviders =>
  initializeMidnightProviders<AccountCircuitId, AccountPrivateState>(wallet, LOCALNET, {
    privateStateStoreName: store,
    zkConfigPath: ACCOUNT_ARTEFACTS,
  });
