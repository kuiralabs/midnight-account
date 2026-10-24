// The network an application names, and the context every entry point
// takes. midnight-js keeps the network id for the whole process, so a
// second network in one process is refused rather than silently switched.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getNetworkId } from '@midnight-ntwrk/midnight-js-network-id';
import { NetworkConflictError, networkOf } from '../src/context.ts';
import { accountContext } from '../src/nodeContext.ts';

const ENDPOINTS = { networkId: 'undeployed', node: 'http://127.0.0.1:9944', indexer: 'http://127.0.0.1:8088/api/v4/graphql', proofServer: 'http://127.0.0.1:6300' };
const ARTEFACTS = '/nowhere';

describe('the network an application names', () => {
  it('derives the WebSocket endpoints from the http ones', () => {
    const network = networkOf(ENDPOINTS);
    assert.equal(network.nodeWS, 'ws://127.0.0.1:9944');
    assert.equal(network.indexerWS, 'ws://127.0.0.1:8088/api/v4/graphql/ws');
  });

  it('drops a trailing slash', () => {
    assert.equal(networkOf({ ...ENDPOINTS, node: 'https://node.example/' }).node, 'https://node.example');
  });

  it('refuses an endpoint that is not http(s)', () => {
    assert.throws(() => networkOf({ ...ENDPOINTS, indexer: 'ws://127.0.0.1:8088' }), /indexer must be an http\(s\) URL/);
  });

  it('refuses a network without an id', () => {
    assert.throws(() => networkOf({ ...ENDPOINTS, networkId: '' }), /network id/);
  });
});

describe('the context', () => {
  it('sets the network id midnight-js reads', () => {
    accountContext({ network: networkOf(ENDPOINTS), artefacts: ARTEFACTS });
    assert.equal(getNetworkId(), 'undeployed');
  });

  it('takes the same network again', () => {
    assert.doesNotThrow(() => accountContext({ network: networkOf(ENDPOINTS), artefacts: ARTEFACTS }));
  });

  it('refuses a second network in the same process', () => {
    assert.throws(() => accountContext({ network: networkOf({ ...ENDPOINTS, networkId: 'preview' }), artefacts: ARTEFACTS }), NetworkConflictError);
    assert.equal(getNetworkId(), 'undeployed');
  });

  it('refuses proving artefacts at a relative directory', () => {
    assert.throws(() => accountContext({ network: networkOf(ENDPOINTS), artefacts: 'managed/Account' }), /must be an absolute path/);
  });

  it('reads the system clock and discards progress unless given others', () => {
    const context = accountContext({ network: networkOf(ENDPOINTS), artefacts: ARTEFACTS });
    assert.ok(Math.abs(context.clock().getTime() - Date.now()) < 1000);
    assert.doesNotThrow(() => context.progress({ kind: 'step', step: 'issue-grant', seconds: 1 }));
  });

  it('keeps the clock and the listener it is given', () => {
    const heard: unknown[] = [];
    const at = new Date('2026-10-18T00:00:00Z');
    const context = accountContext({ network: networkOf(ENDPOINTS), artefacts: ARTEFACTS, clock: () => at, progress: (event) => heard.push(event) });
    context.progress({ kind: 'step', step: 'issue-grant', seconds: 2 });
    assert.equal(context.clock(), at);
    assert.deepEqual(heard, [{ kind: 'step', step: 'issue-grant', seconds: 2 }]);
  });
});
