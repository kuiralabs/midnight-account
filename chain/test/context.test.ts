// The network an application names, and the context every entry point
// takes. midnight-js reads the network id from the providers, so each
// context's providers carry its own network, and two networks can be acted
// on in one process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { networkOf } from '../src/context.ts';
import { accountContext } from '../src/nodeContext.ts';
import { type FeeWallet, accountProviders } from '../src/providers.ts';
import { TEST_STORE_PASSWORD } from './support.ts';

const ENDPOINTS = { networkId: 'undeployed', node: 'http://127.0.0.1:9944', indexer: 'http://127.0.0.1:8088/api/v4/graphql', proofServer: 'http://127.0.0.1:6300' };
const ARTEFACTS = '/nowhere';
// Only what the providers read of a wallet: its coin key, which scopes the store.
const WALLET = { getCoinPublicKey: () => 'c0'.repeat(32) } as unknown as FeeWallet;
const LOCATION = { database: '/nowhere/db', store: 'account', password: () => TEST_STORE_PASSWORD };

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
  it("gives midnight-js the network's id on the providers", () => {
    const context = accountContext({ network: networkOf(ENDPOINTS), artefacts: ARTEFACTS });
    assert.equal(accountProviders(context, WALLET, LOCATION).config.networkId, 'undeployed');
  });

  it('acts on a second network in the same process, each context on its own', () => {
    const undeployed = accountContext({ network: networkOf(ENDPOINTS), artefacts: ARTEFACTS });
    const preview = accountContext({ network: networkOf({ ...ENDPOINTS, networkId: 'preview' }), artefacts: ARTEFACTS });
    assert.equal(accountProviders(preview, WALLET, LOCATION).config.networkId, 'preview');
    assert.equal(accountProviders(undeployed, WALLET, LOCATION).config.networkId, 'undeployed');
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
