// Section 4.4: which client_id strings are hashed and which are refused.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { INVALID_REQUEST, InvalidClientId, isNormalisedClientId, originHash } from '../src/grants/index.ts';

describe('client_id normalisation', () => {
  const accepted = [
    'https://bank.example',
    'https://bank.example:8443',
    'http://localhost:3000',
    'https://xn--bnk-qla.example',
    'rdns:com.example.agent',
    'mais:agent-7.v1',
    'self:laptop_2',
  ];
  for (const clientId of accepted) {
    it(`accepts ${clientId}`, () => assert.equal(isNormalisedClientId(clientId), true));
  }

  const refused = [
    ['an upper-case host', 'https://Bank.example'],
    ['a trailing slash', 'https://bank.example/'],
    ['a path', 'https://bank.example/login'],
    ['the default port', 'https://bank.example:443'],
    ['a Unicode host', 'https://bänk.example'],
    ['an opaque origin', 'data:text/plain,hello'],
    ['an upper-case reverse DNS', 'rdns:Com.Example'],
    ['an empty reverse-DNS label', 'rdns:com..example'],
    ['a reverse DNS over 253 bytes', `rdns:${'a'.repeat(254)}`],
    ['a mais id over 128 bytes', `mais:${'a'.repeat(129)}`],
    ['a self label with a space', 'self:my laptop'],
    ['a self label over 64 bytes', `self:${'a'.repeat(65)}`],
    ['an empty self label', 'self:'],
    ['no production at all', 'bank.example'],
  ] as const;
  for (const [what, clientId] of refused) {
    it(`refuses ${what}`, () => assert.equal(isNormalisedClientId(clientId), false));
  }

  it('origin_hash refuses a client_id it would otherwise hash, with invalid_request', () => {
    assert.throws(
      () => originHash('https://Bank.example'),
      (error: unknown) => error instanceof InvalidClientId && error.code === INVALID_REQUEST,
    );
  });
});
