// The account's refusals, named by the contract's own assertions: the SDK's
// list is the contract's, and a failure midnight-js reports is named by the
// assertion in it, the longest when one contains another.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { ACCOUNT_ASSERTIONS, AccountRefusalError, accountRefusalOf } from '../src/errors.ts';

const CONTRACT = new URL('../../account/contract/Account.compact', import.meta.url);

describe("the account's refusals", () => {
  it('are every assertion the contract makes, and no other', () => {
    const asserted = new Set([...readFileSync(CONTRACT, 'utf8').matchAll(/assert\([^;]*?,\s*"([^"]+)"\)/gs)].map((match) => match[1]));
    assert.deepEqual([...ACCOUNT_ASSERTIONS].sort(), [...asserted].sort());
  });

  it('are named from what midnight-js throws', () => {
    const refusal = accountRefusalOf(new Error('Error: failed assert: grant not live'));
    assert.ok(refusal instanceof AccountRefusalError);
    assert.equal(refusal.assertion, 'grant not live');
  });

  it('name the longer assertion when one contains another', () => {
    assert.equal(accountRefusalOf(new Error('failed assert: over the per-call cap'))?.assertion, 'over the per-call cap');
    assert.equal(accountRefusalOf(new Error('failed assert: over the cap'))?.assertion, 'over the cap');
    assert.equal(accountRefusalOf(new Error('failed assert: unknown device entry'))?.assertion, 'unknown device entry');
  });

  it('are found in an error that wraps another', () => {
    const wrapped = new Error('the call could not be built', { cause: new Error('failed assert: recipient not granted') });
    assert.equal(accountRefusalOf(wrapped)?.assertion, 'recipient not granted');
  });

  it('are not found where the account refused nothing', () => {
    assert.equal(accountRefusalOf(new Error('fetch failed')), undefined);
    assert.equal(accountRefusalOf(undefined), undefined);
  });
});
