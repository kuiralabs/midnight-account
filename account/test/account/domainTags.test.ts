// The contract carries each gated circuit's domain tag precomputed; this
// fails if the block differs from what scripts/domainTags.ts generates from
// the recipes' tag builders. Regenerate with `node scripts/domainTags.ts --write`.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { BEGIN, CONTRACT_PATH, END, domainTagBlock } from '../../scripts/domainTags.ts';

it("the contract's precomputed domain tags are the hashes of their tag strings", () => {
  const source = readFileSync(CONTRACT_PATH, 'utf8');
  assert.equal(source.slice(source.indexOf(BEGIN), source.indexOf(END) + END.length), domainTagBlock());
});
