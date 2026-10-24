// What the package offers: its entry points and nothing else (no module is
// reachable by a wildcard), each built from the entry module of its name,
// which is what the build compiles; nothing of the repository's application
// side is among them.

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, it } from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
// tsconfig files allow comments; the build's has whole-line ones only.
const jsonWithComments = (text: string): { readonly files: readonly string[] } => JSON.parse(text.replace(/^\s*\/\/.*$/gm, ''));

const ENTRY_POINTS = ['addresses', 'agent', 'artefacts', 'browser', 'connector', 'context', 'contract', 'deposit', 'errors', 'owner', 'reader', 'testing'];

const manifest: { readonly exports: Readonly<Record<string, { readonly types: string; readonly default: string }>> } = JSON.parse(read('../package.json'));

describe("the package's exports", () => {
  it('are the entry points, by name, and nothing else', () => {
    assert.deepEqual(Object.keys(manifest.exports).sort(), ENTRY_POINTS.map((name) => `./${name}`));
  });

  it('reach no module by a wildcard', () => {
    assert.ok(Object.keys(manifest.exports).every((key) => !key.includes('*')));
  });

  it('each point at the built entry module of its name', () => {
    for (const name of ENTRY_POINTS) {
      assert.deepEqual(manifest.exports[`./${name}`], { types: `./dist/src/entry/${name}.d.ts`, default: `./dist/src/entry/${name}.js` });
      assert.ok(existsSync(new URL(`../src/entry/${name}.ts`, import.meta.url)), `src/entry/${name}.ts`);
    }
  });

  it('are what the build compiles, and every entry module is one', () => {
    assert.deepEqual([...jsonWithComments(read('../tsconfig.build.json')).files].sort(), ENTRY_POINTS.map((name) => `src/entry/${name}.ts`));
    assert.deepEqual(readdirSync(new URL('../src/entry/', import.meta.url)).sort(), ENTRY_POINTS.map((name) => `${name}.ts`));
  });
});
