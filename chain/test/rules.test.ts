// The rules the SDK keeps (docs/sdk-surface.md), checked against its sources
// rather than trusted to review: it reads no environment, prints nothing,
// reads the system clock only as the default clock, sets the network id only
// from the context, writes files only where an application named, and never
// reaches into the application side of this repository.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SDK = fileURLToPath(new URL('../src/', import.meta.url));

// Each SDK module's code, with its line comments taken out, so a rule is
// judged on what runs, not on what a comment says.
const modules: ReadonlyMap<string, string> = new Map(
  readdirSync(SDK)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => [name, readFileSync(join(SDK, name), 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '')] as const),
);

// The modules where `pattern` appears.
const where = (pattern: RegExp): readonly string[] => [...modules].filter(([, code]) => pattern.test(code)).map(([name]) => name).sort();

describe('the SDK', () => {
  it('has modules to check', () => {
    assert.ok(modules.size > 10);
  });

  it('reads no environment variable', () => {
    assert.deepEqual(where(/process\.env/), []);
  });

  it('prints nothing', () => {
    assert.deepEqual(where(/\bconsole\.|process\.(stdout|stderr)/), []);
  });

  it('reads the system clock only as the default clock, and in the stores\' test suite, which checks a store stamps by it', () => {
    assert.deepEqual(where(/Date\.now\(|new Date\(\)/), ['context.ts', 'testing.ts']);
  });

  it('sets the network id midnight-js reads only when a context is built', () => {
    assert.deepEqual(where(/setNetworkId\(/), ['context.ts']);
  });

  it('writes files only in the artefact cache and the directory store, under the directories an application names', () => {
    assert.deepEqual(where(/\b(writeFileSync|renameSync|mkdirSync|createWriteStream|unlinkSync|rmSync|copyFile|appendFileSync)\b/), ['artefacts.ts', 'directoryStore.ts']);
  });

  it('imports nothing from the application side', () => {
    assert.deepEqual(where(/from '\.\.\/(app|cli|scripts)\/|from '\.\.\/driver\.ts'/), []);
  });

  it('never loads the test kit', () => {
    assert.deepEqual(where(/@midnight-ntwrk\/testkit-js/), []);
  });
});
