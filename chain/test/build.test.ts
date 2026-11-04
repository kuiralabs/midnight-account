// The compiled account a process runs is the build for the Compact runtime the
// application installed: the stagenet build for 0.18, which pins no caller,
// the release candidates' for 0.20. And the midnight-js line in use is read
// from the library itself. Under this repository's install (the release
// candidates), that is the build with the caller pin and the era-naming line.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { versionString } from '@midnight-ntwrk/compact-runtime';
import { ACCOUNT_BUILD, ACCOUNT_BUILD_NAME, buildNameFor, compiledContract, supportsCallerPin } from '../src/build.ts';
import { namesEras } from '../src/midnightJs.ts';

describe("the account's build", () => {
  it('is the stagenet build for compact-runtime 0.18, and the release candidates otherwise', () => {
    assert.equal(buildNameFor('0.18.0-rc.1'), 'AccountStagenet');
    assert.equal(buildNameFor('0.18.0'), 'AccountStagenet');
    assert.equal(buildNameFor('0.20.0'), 'Account');
  });

  it("is the release candidates' under this install, which pins a caller, and loads its contract", () => {
    assert.equal(versionString.startsWith('0.20.'), true);
    assert.equal(ACCOUNT_BUILD_NAME, 'Account');
    assert.equal(supportsCallerPin(), true);
    assert.equal(typeof compiledContract.Contract, 'function');
    assert.ok(ACCOUNT_BUILD.endsWith('/managed/Account'));
  });

  it('reads the midnight-js line from the library: the release candidates name eras', () => {
    assert.equal(namesEras, true);
  });
});
