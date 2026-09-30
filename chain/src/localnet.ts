// The local ledger-9 network of infra/docker-compose.yml: every endpoint the
// on-chain code uses, in one place. Hosts and ports can be overridden for a
// network run elsewhere.

import { setNetworkId } from '@midnight-ntwrk/midnight-js-network-id';
import type { EnvironmentConfiguration } from '@midnight-ntwrk/testkit-js';

const HOST = process.env.MIDNIGHT_BENCH_HOST ?? 'localhost';
const NODE_PORT = process.env.MIDNIGHT_BENCH_NODE_PORT ?? '9944';
const INDEXER_PORT = process.env.MIDNIGHT_BENCH_INDEXER_PORT ?? '8088';
const PROOF_SERVER_PORT = process.env.MIDNIGHT_BENCH_PROOF_SERVER_PORT ?? '6300';

// The indexer's GraphQL API, version 4.
const INDEXER_API_PATH = '/api/v4/graphql';

// A dev-preset chain is `undeployed`. midnight-js reads it from process-wide
// state, so importing this module sets it.
export const NETWORK_ID = 'undeployed';
setNetworkId(NETWORK_ID);

// The dev preset's genesis wallet, funded with Night (wallet SDK docs
// snippets). It pays the fees of the deploy and of the owner's calls.
export const GENESIS_SEED = '0000000000000000000000000000000000000000000000000000000000000001';

// Another funded genesis wallet (testkit-js's LocalTestEnvironment lists the
// dev preset's four), which pays the agent's own fees: the agent is a
// separate party from the owner.
export const AGENT_FEE_SEED = '0000000000000000000000000000000000000000000000000000000000000002';

// A third, whose shielded coin key is the merchant the agent pays.
export const MERCHANT_SEED = '0000000000000000000000000000000000000000000000000000000000000003';

export const LOCALNET: EnvironmentConfiguration = {
  networkId: NETWORK_ID,
  walletNetworkId: NETWORK_ID,
  node: `http://${HOST}:${NODE_PORT}`,
  nodeWS: `ws://${HOST}:${NODE_PORT}`,
  indexer: `http://${HOST}:${INDEXER_PORT}${INDEXER_API_PATH}`,
  indexerWS: `ws://${HOST}:${INDEXER_PORT}${INDEXER_API_PATH}/ws`,
  proofServer: `http://${HOST}:${PROOF_SERVER_PORT}`,
  faucet: undefined,
};
