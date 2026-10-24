// What the tests act in: a local network's endpoints (nothing need listen
// there unless a test says so) and the repository's own build of the
// account as the proving artefacts.

import { ACCOUNT_BUILD } from '../src/account.ts';
import { type AccountContext, type NetworkEndpoints, networkOf } from '../src/context.ts';
import { type ContextOptions, accountContext } from '../src/nodeContext.ts';

export const TEST_ENDPOINTS: NetworkEndpoints = {
  networkId: 'undeployed',
  node: 'http://127.0.0.1:9',
  indexer: 'http://127.0.0.1:9/api/v4/graphql',
  proofServer: 'http://127.0.0.1:9',
};

export const testContext = (overrides: Partial<NetworkEndpoints> = {}, options: Omit<Partial<ContextOptions>, 'network'> = {}): AccountContext =>
  accountContext({ network: networkOf({ ...TEST_ENDPOINTS, ...overrides }), artefacts: ACCOUNT_BUILD, ...options });

// A password midnight-js's strength policy accepts, for stores the tests make.
export const TEST_STORE_PASSWORD = 'Tq7!vR2#mZ9@wL4$';
