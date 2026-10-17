// The local ledger-9 network of infra/docker-compose.yml: every endpoint the
// on-chain code uses, in one place. Hosts and ports can be overridden for a
// network run elsewhere, and a caller with its own endpoints (another wallet's
// tools, say) gives each as a URL: MIDNIGHT_ACCOUNT_NODE_URL,
// MIDNIGHT_ACCOUNT_INDEXER_URL (the GraphQL endpoint) and
// MIDNIGHT_ACCOUNT_PROOF_SERVER_URL, all http(s).

import { setNetworkId } from '@midnight-ntwrk/midnight-js-network-id';
import type { NetworkId } from '@midnightntwrk/wallet-sdk';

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

// An endpoint given as a URL, without a trailing slash; undefined when not given.
const urlFromEnvironment = (name: string): string | undefined => {
  const value = process.env[name];
  if (value === undefined) return undefined;
  if (!/^https?:\/\//.test(value)) throw new Error(`${name} must be an http(s) URL: ${JSON.stringify(value)}`);
  return value.replace(/\/+$/, '');
};

// The WebSocket form of an http(s) URL.
const webSocketOf = (url: string): string => url.replace(/^http/, 'ws');

const NODE = urlFromEnvironment('MIDNIGHT_ACCOUNT_NODE_URL') ?? `http://${HOST}:${NODE_PORT}`;
const INDEXER = urlFromEnvironment('MIDNIGHT_ACCOUNT_INDEXER_URL') ?? `http://${HOST}:${INDEXER_PORT}${INDEXER_API_PATH}`;
const PROOF_SERVER = urlFromEnvironment('MIDNIGHT_ACCOUNT_PROOF_SERVER_URL') ?? `http://${HOST}:${PROOF_SERVER_PORT}`;

// A network's endpoints, in the shape testkit-js's wallet takes them (its
// EnvironmentConfiguration), so the repository's seed wallets are built from
// it as it is, without a client's code depending on testkit-js.
export type Network = {
  readonly networkId: string;
  readonly walletNetworkId: NetworkId.NetworkId;
  readonly node: string;
  readonly nodeWS: string;
  readonly indexer: string;
  readonly indexerWS: string;
  readonly proofServer: string;
  readonly faucet: string | undefined;
};

export const LOCALNET: Network = {
  networkId: NETWORK_ID,
  walletNetworkId: NETWORK_ID,
  node: NODE,
  nodeWS: webSocketOf(NODE),
  indexer: INDEXER,
  indexerWS: `${webSocketOf(INDEXER)}/ws`,
  proofServer: PROOF_SERVER,
  faucet: undefined,
};
