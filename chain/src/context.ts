// The network an application names, and the context every entry point of
// the SDK takes: the network, where the proving keys come from, how a
// private-state database is named, the clock and the progress listener.
// Nothing in the SDK has a default endpoint, path or network; an application
// names them all here, choosing from the known networks (networks.ts) or
// naming its own. This module runs anywhere; the context a Node
// application builds from a directory or the SDK's cache is nodeContext.ts's.

import { getNetworkId, setNetworkId } from '@midnight-ntwrk/midnight-js-network-id';
import type { ZKConfigProvider } from '@midnight-ntwrk/midnight-js-types';
import { type ProgressListener, ignoreProgress } from './progress.ts';

// A network's endpoints. The WebSocket ones follow from the http(s) ones:
// the node's by scheme, the indexer's by its API's `/ws` path.
export type Network = {
  readonly networkId: string;
  readonly node: string;
  readonly nodeWS: string;
  readonly indexer: string;
  readonly indexerWS: string;
  readonly proofServer: string;
};

export type NetworkEndpoints = {
  readonly networkId: string;
  // The node, http(s).
  readonly node: string;
  // The indexer's GraphQL endpoint, http(s).
  readonly indexer: string;
  // The proof server, http(s).
  readonly proofServer: string;
};

const HTTP_URL = /^https?:\/\//;
const INDEXER_SUBSCRIPTION_PATH = '/ws';

const httpEndpoint = (name: string, value: string): string => {
  if (!HTTP_URL.test(value)) throw new Error(`the ${name} must be an http(s) URL: ${JSON.stringify(value)}`);
  return value.replace(/\/+$/, '');
};

const webSocketOf = (url: string): string => url.replace(/^http/, 'ws');

export const networkOf = ({ networkId, node, indexer, proofServer }: NetworkEndpoints): Network => {
  if (networkId === '') throw new Error('a network needs a network id');
  const nodeUrl = httpEndpoint('node', node);
  const indexerUrl = httpEndpoint('indexer', indexer);
  return {
    networkId,
    node: nodeUrl,
    nodeWS: webSocketOf(nodeUrl),
    indexer: indexerUrl,
    indexerWS: `${webSocketOf(indexerUrl)}${INDEXER_SUBSCRIPTION_PATH}`,
    proofServer: httpEndpoint('proof server', proofServer),
  };
};

// Where the proving keys are read from, as midnight-js reads them: a
// directory's (on Node), the SDK's cache's, or one an application builds, a
// page fetching them over HTTP, say.
export type KeySource = { readonly provider: <K extends string>() => ZKConfigProvider<K> };

// How the private-state database an application names is checked before it
// is opened: on Node an absolute path, so nothing lands under the working
// directory; in a browser the name of an IndexedDB database.
export type DatabaseCheck = (database: string) => void;

// The time, wherever the SDK judges time off chain.
export type Clock = () => Date;

export type AccountContext = {
  readonly network: Network;
  readonly keys: KeySource;
  readonly checkDatabase: DatabaseCheck;
  readonly clock: Clock;
  readonly progress: ProgressListener;
};

export type CoreContextOptions = {
  readonly network: Network;
  readonly keys: KeySource;
  readonly checkDatabase?: DatabaseCheck;
  readonly clock?: Clock;
  readonly progress?: ProgressListener;
};

// A database name is any name but the empty one, wherever no stricter check is given.
export const namedDatabase: DatabaseCheck = (database) => {
  if (database === '') throw new Error('the private-state database needs a name');
};

// midnight-js keeps one network id for the whole process, so one process can
// act on one network only.
export class NetworkConflictError extends Error {
  override readonly name = 'NetworkConflictError';
  readonly current: string;
  readonly requested: string;

  constructor(current: string, requested: string) {
    super(`this process acts on the ${current} network; midnight-js keeps one network id per process, so it cannot act on ${requested} too`);
    this.current = current;
    this.requested = requested;
  }
}

const currentNetworkId = (): string | undefined => {
  try {
    return getNetworkId();
  } catch {
    return undefined;
  }
};

// The system's clock: the default wherever the SDK reads the time, and the
// one that judges a file's age, which the file system stamps by it.
export const systemClock: Clock = () => new Date();

// The context over keys the application supplies, as a page builds it.
export const contextOf = ({ network, keys, checkDatabase = namedDatabase, clock = systemClock, progress = ignoreProgress }: CoreContextOptions): AccountContext => {
  const current = currentNetworkId();
  if (current !== undefined && current !== network.networkId) throw new NetworkConflictError(current, network.networkId);
  setNetworkId(network.networkId);
  return { network, keys, checkDatabase, clock, progress };
};
