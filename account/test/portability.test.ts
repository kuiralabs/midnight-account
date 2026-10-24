// The library runs wherever a web page or a phone's JavaScript does, not only
// on Node: no source file imports a Node module or reaches for Node's
// globals. Its crypto is noble's, and its randomness the platform's
// `crypto.getRandomValues`.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const SOURCE = new URL('../src/', import.meta.url).pathname;
const NODE_ONLY = [/from ['"]node:/, /from ['"](crypto|fs|path|os|buffer|util)['"]/, /\bBuffer\b/, /\bprocess\./, /\brequire\(/];

const sources = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sources(join(directory, entry.name)) : entry.name.endsWith('.ts') ? [join(directory, entry.name)] : [],
  );

describe('the library source', () => {
  it('uses nothing that only Node has', () => {
    const found = sources(SOURCE).flatMap((file) =>
      NODE_ONLY.filter((pattern) => pattern.test(readFileSync(file, 'utf8'))).map((pattern) => `${file.slice(SOURCE.length)}: ${pattern}`),
    );
    assert.deepEqual(found, []);
  });
});
