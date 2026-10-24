// The proving keys over HTTP, as a page reads them: each file of the build is
// fetched from the base URL under compactc's layout and checked against the
// build's own manifest, so a changed file, or another build's, is refused;
// a failed fetch is an ArtefactFetchError; with a cache, a file is fetched
// once and checked again each time it is read.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { ArtefactFetchError } from '../src/errors.ts';
import { type KeyCache, fetchedKeys } from '../src/fetchKeys.ts';

const BUILD = new URL('../managed/Account/', import.meta.url);
const FROM = 'https://keys.example/build/';
const CIRCUIT = 'rotate_enc_key_with_jubjub';

// The server: the build's files, by URL, or `served` in their place.
const serving = (served: (path: string, bytes: Uint8Array<ArrayBuffer>) => Response = (_, bytes) => new Response(bytes)) => {
  const asked: string[] = [];
  const serve = (async (input: string | URL | Request) => {
    const url = String(input);
    asked.push(url);
    if (!url.startsWith(FROM)) return new Response('', { status: 404 });
    const path = url.slice(FROM.length);
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = new Uint8Array(readFileSync(new URL(path, BUILD)));
    } catch {
      return new Response('', { status: 404 });
    }
    return served(path, bytes);
  }) as typeof fetch;
  return { fetch: serve, asked };
};

const memoryCache = (): KeyCache & { readonly size: () => number } => {
  const kept = new Map<string, Response>();
  return { match: async (url) => kept.get(url)?.clone(), put: async (url, response) => void kept.set(url, response), size: () => kept.size };
};

describe('the proving keys over HTTP', () => {
  it("are read under compactc's layout, each as the build's manifest certifies it", async () => {
    const { fetch, asked } = serving();
    const keys = fetchedKeys({ from: FROM, fetch }).provider<string>();
    assert.ok((await keys.getProverKey(CIRCUIT)).length > 0);
    assert.ok((await keys.getVerifierKey(CIRCUIT)).length > 0);
    assert.ok((await keys.getZKIR(CIRCUIT)).length > 0);
    assert.deepEqual(asked, [`${FROM}keys/${CIRCUIT}.prover`, `${FROM}keys/${CIRCUIT}.verifier`, `${FROM}zkir/${CIRCUIT}.bzkir`]);
    assert.equal(await keys.getArtifactRuntimeVersion(), '0.20.0');
  });

  it('refuse a file that is not the one the manifest certifies', async () => {
    const { fetch } = serving((_, bytes) => {
      const changed = bytes.slice();
      changed[0] = (changed[0] ?? 0) ^ 1;
      return new Response(changed);
    });
    await assert.rejects(fetchedKeys({ from: FROM, fetch }).provider<string>().getVerifierKey(CIRCUIT), /integrity check/);
  });

  it('are an ArtefactFetchError when the server does not serve them', async () => {
    const { fetch } = serving();
    await assert.rejects(fetchedKeys({ from: 'https://elsewhere.example/', fetch }).provider<string>().getVerifierKey(CIRCUIT), ArtefactFetchError);
  });

  it('with a cache, are fetched once and checked again each time they are read', async () => {
    const { fetch, asked } = serving();
    const cache = memoryCache();
    const keys = fetchedKeys({ from: FROM, fetch, cache }).provider<string>();
    await keys.getVerifierKey(CIRCUIT);
    await keys.getVerifierKey(CIRCUIT);
    assert.equal(asked.length, 1);
    assert.equal(cache.size(), 1);
    const tampered: KeyCache = { match: async () => new Response(new Uint8Array([1, 2, 3])), put: async () => {} };
    await assert.rejects(fetchedKeys({ from: FROM, fetch, cache: tampered }).provider<string>().getVerifierKey(CIRCUIT), /integrity check/);
  });

  it('refuse a circuit name that would leave the layout', async () => {
    const { fetch } = serving();
    await assert.rejects(fetchedKeys({ from: FROM, fetch }).provider<string>().getProverKey('../compiler/contract-info'));
  });
});
