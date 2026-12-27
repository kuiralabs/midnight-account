// The compiled account a process runs is compactc 0.37.0's build, for the
// compact-runtime this repository installs (0.22), and its contract loads.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { versionString } from '@midnight-ntwrk/compact-runtime';
import { ACCOUNT_BUILD, compiledContract } from '../src/build.ts';

describe("the account's build", () => {
  it('is the Account build, on the installed compact-runtime, and loads its contract', () => {
    assert.equal(versionString.startsWith('0.22.'), true);
    assert.equal(typeof compiledContract.Contract, 'function');
    assert.ok(ACCOUNT_BUILD.endsWith('/managed/Account'));
  });
});
