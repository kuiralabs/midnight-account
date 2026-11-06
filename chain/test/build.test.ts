// The compiled account a process runs is the build for the Compact runtime the
// application installed: the stagenet build for 0.18, which pins no caller,
// the Account build for 0.21. And the midnight-js line in use is read from the
// library itself. Under this repository's install (compact-runtime 0.21,
// midnight-js 5.0.0), that is the build with the caller pin and the line that
// passes ledger values as handles.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { versionString } from '@midnight-ntwrk/compact-runtime';
import { ACCOUNT_BUILD, ACCOUNT_BUILD_NAME, buildNameFor, compiledContract, supportsCallerPin } from '../src/build.ts';
import { usesLedgerHandles } from '../src/midnightJs.ts';

describe("the account's build", () => {
  it('is the stagenet build for compact-runtime 0.18, and the Account build otherwise', () => {
    assert.equal(buildNameFor('0.18.0-rc.1'), 'AccountStagenet');
    assert.equal(buildNameFor('0.18.0'), 'AccountStagenet');
    assert.equal(buildNameFor('0.21.0'), 'Account');
  });

  it('is the Account build under this install, which pins a caller, and loads its contract', () => {
    assert.equal(versionString.startsWith('0.21.'), true);
    assert.equal(ACCOUNT_BUILD_NAME, 'Account');
    assert.equal(supportsCallerPin(), true);
    assert.equal(typeof compiledContract.Contract, 'function');
    assert.ok(ACCOUNT_BUILD.endsWith('/managed/Account'));
  });

  it('reads the midnight-js line from the library: 5.0.0 passes ledger values as handles', () => {
    assert.equal(usesLedgerHandles, true);
  });
});
