// The networks an application chooses from: each names the build that runs
// it, a network is refused under a build that does not run it, and with none
// named the one the install's build runs is chosen. Under this repository's
// install (the release candidates) that is the local ledger-9 network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { networkOf } from '../src/context.ts';
import { KNOWN_NETWORKS, NetworkBuildMismatchError, UnknownNetworkError, knownNetwork } from '../src/networks.ts';

describe('the known networks', () => {
  it("is, with none named, the network the install's build runs", () => {
    assert.equal(knownNetwork(undefined).networkId, 'undeployed');
    assert.equal(knownNetwork(undefined, 'AccountStagenet').networkId, 'stagenet');
  });

  it('holds one network per build, so the build names its network', () => {
    const networks = Object.values(KNOWN_NETWORKS);
    assert.equal(new Set(networks.map((known) => known.build)).size, networks.length);
  });

  it('is the network named, when the build runs it', () => {
    const stagenet = knownNetwork('stagenet', 'AccountStagenet');
    assert.deepEqual(stagenet, KNOWN_NETWORKS.stagenet);
    assert.equal(stagenet.connectorId, 'StageNet');
  });

  it('refuses a network the build does not run, naming both', () => {
    assert.throws(
      () => knownNetwork('stagenet', 'Account'),
      (error: unknown) => error instanceof NetworkBuildMismatchError && error.code === 'NETWORK_BUILD_MISMATCH' && error.network === 'stagenet' && error.networkBuild === 'AccountStagenet' && error.build === 'Account',
    );
  });

  it('refuses a name it does not know, naming the ones it does', () => {
    assert.throws(
      () => knownNetwork('preview'),
      (error: unknown) => error instanceof UnknownNetworkError && error.code === 'UNKNOWN_NETWORK' && error.network === 'preview' && error.known.join() === 'undeployed,stagenet',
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
