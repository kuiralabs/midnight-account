// The networks the account runs on, for an application to choose from: each
// one's id as midnight-js names it, its name in midnight-wallet-connector, and
// its node and indexer. Nothing in the SDK reads this list itself: an
// application picks a network from it (or names its own endpoints) and gives
// the endpoints to networkOf. The proof server is the application's to name,
// since it runs where the application chooses.

export type KnownNetwork = {
  readonly networkId: string;
  // The network's name in midnight-wallet-connector, for a fee wallet reached
  // over a DApp connector.
  readonly connectorId: string;
  // The node, http(s).
  readonly node: string;
  // The indexer's GraphQL endpoint, http(s).
  readonly indexer: string;
};

export const KNOWN_NETWORKS = {
  undeployed: { networkId: 'undeployed', connectorId: 'Undeployed', node: 'http://127.0.0.1:9944', indexer: 'http://127.0.0.1:8088/api/v4/graphql' },
} as const satisfies Readonly<Record<string, KnownNetwork>>;

export type KnownNetworkName = keyof typeof KNOWN_NETWORKS;

// The network chosen when none is named: the local ledger-9 network.
const DEFAULT_NETWORK: KnownNetworkName = 'undeployed';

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

const isKnown = (name: string): name is KnownNetworkName => Object.hasOwn(KNOWN_NETWORKS, name);

// The network named, or, with none named, the local ledger-9 network; refused
// when the name is not known.
export const knownNetwork = (name: string | undefined): KnownNetwork => {
  if (name === undefined) return KNOWN_NETWORKS[DEFAULT_NETWORK];
  if (!isKnown(name)) throw new UnknownNetworkError(name, Object.keys(KNOWN_NETWORKS));
  return KNOWN_NETWORKS[name];
};
