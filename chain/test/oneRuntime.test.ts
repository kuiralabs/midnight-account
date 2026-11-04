// One copy of Midnight's on-chain runtime in every application that installs
// the SDK. midnight-js-protocol pins it exactly; compact-runtime asks only for
// a range, which a fresh install may meet with a newer copy, and two copies
// break every agent payment (an object of one fails the other's checks:
// "expected instance of StateValue", seen on a local chain). So the SDK
// asks the application for the runtime (a peer dependency), at exactly the
// version midnight-js-protocol pins, in each library set it serves, and the
// application installs that one copy for all three.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';

const RUNTIME = '@midnightntwrk/onchain-runtime-v4';
const PROTOCOL = '@midnight-ntwrk/midnight-js-protocol';

type Manifest = { readonly dependencies?: Readonly<Record<string, string>>; readonly peerDependencies?: Readonly<Record<string, string>> };
const readManifest = (path: string): Manifest => JSON.parse(readFileSync(path, 'utf8'));

const sdk = readManifest(new URL('../package.json', import.meta.url).pathname);
// midnight-js-protocol's own manifest, found from its entry point (its exports name no package.json).
const require = createRequire(import.meta.url);
const protocolEntry = require.resolve(PROTOCOL);
const protocolManifestPath = (() => {
  for (let directory = dirname(protocolEntry); directory !== dirname(directory); directory = dirname(directory)) {
    try {
      const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { readonly name?: string };
      if (manifest.name === PROTOCOL) return join(directory, 'package.json');
    } catch {
      // no manifest at this level: look further up
    }
  }
  throw new Error(`no package.json found for ${PROTOCOL}`);
})();
const protocol = readManifest(protocolManifestPath);

describe("Midnight's on-chain runtime", () => {
  it('is asked of the application at exactly the version midnight-js-protocol pins, and at no other', () => {
    const pinned = protocol.dependencies?.[RUNTIME];
    assert.ok(pinned !== undefined && /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(pinned), `${PROTOCOL} pins ${RUNTIME} exactly`);
    const asked = (sdk.peerDependencies?.[RUNTIME] ?? '').split('||').map((version) => version.trim());
    assert.ok(asked.includes(pinned), `the SDK asks for ${RUNTIME} ${pinned}`);
    assert.ok(asked.every((version) => /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)), 'every version asked for is exact');
    assert.equal(sdk.dependencies?.[RUNTIME], undefined, 'the SDK installs no copy of its own');
  });
});
