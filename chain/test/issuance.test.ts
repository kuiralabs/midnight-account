// When an interrupted `issue_grant` can no longer land: midnight-js builds
// every contract call to expire an hour after it is built, and the node
// refuses it after that, judged by block time. Until then a roster entry left
// `issuing` with no grant on chain may still be in flight; after it, the entry
// is abandoned.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ISSUE_WINDOW_SECONDS, issueCouldStillLand } from '../src/issuance.ts';

const STARTED = 1_790_000_000;

describe('an interrupted issue', () => {
  it('may still land within the hour its call is valid for, and a margin', () => {
    assert.equal(issueCouldStillLand(STARTED, STARTED), true);
    assert.equal(issueCouldStillLand(STARTED, STARTED + 60 * 60), true);
    assert.equal(issueCouldStillLand(STARTED, STARTED + ISSUE_WINDOW_SECONDS), true);
  });

  it('can no longer land once that window has passed', () => {
    assert.equal(issueCouldStillLand(STARTED, STARTED + ISSUE_WINDOW_SECONDS + 1), false);
  });

  it('covers more than the call is valid for', () => {
    assert.ok(ISSUE_WINDOW_SECONDS > 60 * 60);
  });
});
