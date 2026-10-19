// The network an application names, and the context every entry point of
// the SDK takes: the network, where the proving keys come from, the clock
// and the progress listener. Nothing in the SDK has a default endpoint, path
// or network; an application names them all here.

import { isAbsolute } from 'node:path';
import { getNetworkId, setNetworkId } from '@midnight-ntwrk/midnight-js-network-id';
import type { ArtefactCache } from './artefacts.ts';
import type { ProgressListener } from './progress.ts';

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

// Where the proving keys are read from: a directory laid out as compactc
// writes it, or the SDK's cache, which fetches each file when first needed.
export type ArtefactSource = string | ArtefactCache;

// The time, wherever the SDK judges time off chain.
export type Clock = () => Date;

export type AccountContext = {
  readonly network: Network;
  readonly artefacts: ArtefactSource;
  readonly clock: Clock;
  readonly progress: ProgressListener;
};

export type ContextOptions = {
  readonly network: Network;
  readonly artefacts: ArtefactSource;
  readonly clock?: Clock;
  readonly progress?: ProgressListener;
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
const discard: ProgressListener = () => {};

export const accountContext = ({ network, artefacts, clock = systemClock, progress = discard }: ContextOptions): AccountContext => {
  if (typeof artefacts === 'string' && !isAbsolute(artefacts)) throw new Error(`the proving artefacts' directory must be an absolute path, not ${JSON.stringify(artefacts)}`);
  const current = currentNetworkId();
  if (current !== undefined && current !== network.networkId) throw new NetworkConflictError(current, network.networkId);
  setNetworkId(network.networkId);
  return { network, artefacts, clock, progress };
};
