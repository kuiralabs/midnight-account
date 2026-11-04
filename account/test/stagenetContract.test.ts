// The stagenet build of the account is generated from the one source by
// scripts/stagenetContract.ts: the file is what the script makes, it calls no
// kernel.caller(), and it refuses a caller pin at issue and at spend.
// Regenerate with `node scripts/stagenetContract.ts --write`.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { NO_CALLER_PIN, STAGENET_PATH, stagenetContract } from '../scripts/stagenetContract.ts';

const built = readFileSync(STAGENET_PATH, 'utf8');
const code = built.replace(/^\s*\/\/.*$/gm, '');

describe('the stagenet build of the account', () => {
  it('is the file the script generates from the source', () => {
    assert.equal(built, stagenetContract());
  });

  it('calls no kernel.caller(), which its toolchain lacks', () => {
    assert.ok(!code.includes('kernel.caller('));
  });

  it('refuses a caller pin when a grant is issued and when one is spent', () => {
    assert.equal(code.split(`"${NO_CALLER_PIN}"`).length - 1, 2);
  });

  it('is refused as a build when the source no longer has a passage it changes', () => {
    assert.throws(() => stagenetContract(readFileSync(new URL('../contract/Account.compact', import.meta.url), 'utf8').replace('pragma language_version >= 0.26;', '')), /0 copies/);
  });
});
