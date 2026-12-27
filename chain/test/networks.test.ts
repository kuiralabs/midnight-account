// The networks an application chooses from: a network is found by its name,
// a name the list does not hold is refused, and with none named the local
// ledger-9 network is chosen.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { networkOf } from '../src/context.ts';
import { KNOWN_NETWORKS, UnknownNetworkError, knownNetwork } from '../src/networks.ts';

describe('the known networks', () => {
  it('is, with none named, the local ledger-9 network', () => {
    assert.deepEqual(knownNetwork(undefined), KNOWN_NETWORKS.undeployed);
  });

  it('is the network named', () => {
    const undeployed = knownNetwork('undeployed');
    assert.deepEqual(undeployed, KNOWN_NETWORKS.undeployed);
    assert.equal(undeployed.connectorId, 'Undeployed');
  });

  it('refuses a name it does not know, naming the ones it does', () => {
    assert.throws(
      () => knownNetwork('preview'),
      (error: unknown) => error instanceof UnknownNetworkError && error.code === 'UNKNOWN_NETWORK' && error.network === 'preview' && error.known.join() === 'undeployed',
    );
  });

  it('refuses a name that is only an object property, not a network', () => {
    assert.throws(() => knownNetwork('toString'), UnknownNetworkError);
  });

  it("gives endpoints networkOf takes, with the application's proof server", () => {
    for (const known of Object.values(KNOWN_NETWORKS)) {
      const network = networkOf({ networkId: known.networkId, node: known.node, indexer: known.indexer, proofServer: 'http://127.0.0.1:6300' });
      assert.equal(network.indexerWS, `${known.indexer.replace(/^http/, 'ws')}/ws`);
    }
  });
});
