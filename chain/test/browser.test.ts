// The browser entry point reaches no Node module: every module it imports,
// followed through the package's own sources and the compiled contract,
// imports nothing of Node's (no `node:` module, no Node-only package) and
// reaches for no Node global. A page that loads the entry loads nothing
// that needs Node; the Node pieces (the directory store, the artefact cache,
// the Node context) stay in the other entry points.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const ENTRY = fileURLToPath(new URL('../src/entry/browser.ts', import.meta.url));
const NODE_ONLY_PACKAGES = ['@midnight-ntwrk/midnight-js-node-zk-config-provider'];
const NODE_ONLY = [/from ['"]node:/, /import\(['"]node:/, /\bBuffer\b/, /\bprocess\./, /\brequire\(/, /from ['"](fs|path|os|url|crypto|stream|child_process|worker_threads)['"]/];
const IMPORT = /(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

// Every module of this package the entry reaches, by relative import.
const reachable = (start: string): Map<string, string> => {
  const seen = new Map<string, string>();
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    const source = readFileSync(file, 'utf8');
    seen.set(file, source);
    for (const match of source.matchAll(IMPORT)) {
      const specifier = match[1] ?? match[2] ?? '';
      if (specifier.startsWith('.')) visit(normalize(join(dirname(file), specifier.endsWith('.js') && !specifier.includes('managed') ? specifier.replace(/\.js$/, '.ts') : specifier)));
    }
  };
  visit(start);
  return seen;
};

// The code without its comments, which may name anything.
const codeOf = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const packagesOf = (source: string): string[] =>
  [...source.matchAll(IMPORT)].map((match) => match[1] ?? match[2] ?? '').filter((specifier) => !specifier.startsWith('.'));

describe('the browser entry point', () => {
  const modules = reachable(ENTRY);

  it('reaches the owner path: the session, issuance, the device and the reader', () => {
    const names = [...modules.keys()].map((file) => file.split('/src/').pop());
    for (const name of ['session.ts', 'issuance.ts', 'device.ts', 'reader.ts', 'providers.ts', 'connect.ts']) assert.ok(names.includes(name), name);
  });

  it('reaches no module that imports Node or uses its globals', () => {
    const found = [...modules].flatMap(([file, source]) => NODE_ONLY.filter((pattern) => pattern.test(codeOf(source))).map((pattern) => `${file.split('/chain/').pop()}: ${pattern}`));
    assert.deepEqual(found, []);
  });

  it('reaches no Node-only package', () => {
    const found = [...modules].flatMap(([file, source]) => packagesOf(source).filter((name) => NODE_ONLY_PACKAGES.some((only) => name.startsWith(only))).map((name) => `${file.split('/chain/').pop()}: ${name}`));
    assert.deepEqual(found, []);
  });

  it('leaves the Node pieces out', () => {
    const names = [...modules.keys()].map((file) => file.split('/src/').pop());
    for (const name of ['directoryStore.ts', 'artefacts.ts', 'nodeContext.ts', 'deploy.ts']) assert.ok(!names.includes(name), name);
  });
});
