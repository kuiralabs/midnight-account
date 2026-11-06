// The networks the account runs on, for an application to choose from: each
// one's id as midnight-js names it, its name in midnight-wallet-connector, the
// account build that runs it, and its node and indexer. Nothing in the SDK
// reads this list itself: an application picks a network from it (or names
// its own endpoints) and gives the endpoints to networkOf. The proof server
// is the application's to name, since it runs where the application chooses.
// One install runs one of Midnight's library sets, and so one build
// (src/build.ts): stagenet's set runs stagenet, the release candidates' run
// the local ledger-9 networks.

import { type AccountBuildName, ACCOUNT_BUILD_NAME } from './build.ts';

export type KnownNetwork = {
  readonly networkId: string;
  // The network's name in midnight-wallet-connector, for a fee wallet reached
  // over a DApp connector.
  readonly connectorId: string;
  readonly build: AccountBuildName;
  // The node, http(s).
  readonly node: string;
  // The indexer's GraphQL endpoint, http(s).
  readonly indexer: string;
};

export const KNOWN_NETWORKS = {
  undeployed: { networkId: 'undeployed', connectorId: 'Undeployed', build: 'Account', node: 'http://127.0.0.1:9944', indexer: 'http://127.0.0.1:8088/api/v4/graphql' },
  stagenet: { networkId: 'stagenet', connectorId: 'StageNet', build: 'AccountStagenet', node: 'https://rpc.stagenet.shielded.tools', indexer: 'https://indexer.stagenet.shielded.tools/api/v4/graphql' },
} as const satisfies Readonly<Record<string, KnownNetwork>>;

export type KnownNetworkName = keyof typeof KNOWN_NETWORKS;

// A network name the list does not hold.
export class UnknownNetworkError extends Error {
  override readonly name = 'UnknownNetworkError';
  readonly code = 'UNKNOWN_NETWORK';
  readonly network: string;
  readonly known: readonly string[];
  constructor(network: string, known: readonly string[]) {
    super(`no network is known as ${network}; the known ones are ${known.join(', ')}`);
    this.network = network;
    this.known = known;
  }
}

// A network the build this install loads does not run (naming the build that
// does), or a build no known network runs.
export class NetworkBuildMismatchError extends Error {
  override readonly name = 'NetworkBuildMismatchError';
  readonly code = 'NETWORK_BUILD_MISMATCH';
  readonly network: string | undefined;
  // The build that runs `network`.
  readonly networkBuild: AccountBuildName | undefined;
  // The build this install loads.
  readonly build: AccountBuildName;
  constructor(build: AccountBuildName, network?: KnownNetwork) {
    super(network === undefined ? `no known network runs the ${build} build` : `${network.networkId} runs the ${network.build} build, and this install loads ${build}: install the library set that runs ${network.networkId}`);
    this.network = network?.networkId;
    this.networkBuild = network?.build;
    this.build = build;
  }
}

const isKnown = (name: string): name is KnownNetworkName => Object.hasOwn(KNOWN_NETWORKS, name);

// The network named, or, with none named, the one `build` runs; refused when
// the name is not known or `build` does not run it.
export const knownNetwork = (name: string | undefined, build: AccountBuildName = ACCOUNT_BUILD_NAME): KnownNetwork => {
  if (name === undefined) {
    const runs = Object.values(KNOWN_NETWORKS).find((known) => known.build === build);
    if (runs === undefined) throw new NetworkBuildMismatchError(build);
    return runs;
  }
  if (!isKnown(name)) throw new UnknownNetworkError(name, Object.keys(KNOWN_NETWORKS));
  const known = KNOWN_NETWORKS[name];
  if (known.build !== build) throw new NetworkBuildMismatchError(build, known);
  return known;
};
