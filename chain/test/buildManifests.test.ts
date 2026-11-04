// Each build the package ships carries a manifest that certifies every
// circuit's proving key, verifier key and ZKIR: the artefact cache and the
// HTTP key source accept a file only when the manifest names it, so a build
// compiled without its keys (compactc --skip-zk) would ship a package that
// can fetch none. chain 0.3.0-rc.1 shipped the stagenet build that way.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

type Entry = { readonly type: string };
type Manifest = Readonly<Record<string, unknown>> & { readonly keys?: Readonly<Record<string, Entry>>; readonly zkir?: Readonly<Record<string, Entry>> };

const filesIn = (listing: Readonly<Record<string, Entry>> | undefined): Set<string> =>
  new Set(Object.entries(listing ?? {}).filter(([, entry]) => typeof entry === 'object' && entry.type === 'file').map(([name]) => name));

for (const build of ['Account', 'AccountStagenet']) {
  describe(`the ${build} build's manifest`, () => {
    const manifest: Manifest = JSON.parse(readFileSync(new URL(`../managed/${build}/compiler/contract-manifest.json`, import.meta.url), 'utf8'));
    const keys = filesIn(manifest.keys);
    const zkir = filesIn(manifest.zkir);
    const circuits = [...zkir].filter((name) => name.endsWith('.bzkir')).map((name) => name.slice(0, -'.bzkir'.length));

    it('names circuits', () => {
      assert.ok(circuits.length > 0);
    });

    it("certifies every circuit's proving and verifier key", () => {
      const missing = circuits.flatMap((circuit) => [`${circuit}.prover`, `${circuit}.verifier`].filter((name) => !keys.has(name)));
      assert.deepEqual(missing, []);
    });
  });
}
