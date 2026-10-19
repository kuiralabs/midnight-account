// The proving artefacts a client proves with. A cache fills itself one file
// at a time from a source, keeping a file only when it matches this package's
// manifest; a tampered or oversized file, a stalled server, a source of the
// wrong shape and another build's cache are refused, and what a killed fetch
// left is cleaned up. The profile module chooses between that cache and the
// repository's own build when it loads, so those cases run in a process of
// their own.
//
// The source is this repository's own build, as compactc laid it out, or over
// HTTP as a release serves it, every file under its own name. Nothing here
// reaches the network.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ZKConfigRegistry, hashVerifierKey } from '@midnight-ntwrk/midnight-js-types';
import { ACCOUNT_BUILD } from '../src/account.ts';
import { ACCOUNT_BUILD_ID, ArtefactFetchError, BUILD_RELEASE, artefactCache, artefactFailureIn } from '../src/artefacts.ts';
import { describeProgress } from '../src/progress.ts';

const PROFILE = fileURLToPath(new URL('../app/profile.ts', import.meta.url));
// The smallest circuit: the permissionless shielded deposit, 11 MB of keys.
const CIRCUIT = 'deposit_shielded';
const FILES = [`keys/${CIRCUIT}.prover`, `keys/${CIRCUIT}.verifier`, `zkir/${CIRCUIT}.bzkir`];

const made: string[] = [];
const temporaryDirectory = (prefix: string): string => {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  made.push(directory);
  return directory;
};
after(() => {
  for (const directory of made) rmSync(directory, { recursive: true, force: true });
});

// A source with nothing in it: a cache that succeeds with it fetched nothing.
const nowhere = (): string => temporaryDirectory('chain-nowhere-');
// Where a cache's progress goes when a test does not read it.
const quietly = { progress: (): void => {} };

const sameAsBuild = (directory: string, files: readonly string[] = FILES): boolean =>
  files.every((file) => readFileSync(join(directory, file)).equals(readFileSync(join(ACCOUNT_BUILD, file))));

// A file of the build by its own name, as a release holds it.
const releaseFile = (name: string): Buffer | undefined => {
  const path = ['keys', 'zkir'].map((directory) => join(ACCOUNT_BUILD, directory, name)).find((candidate) => existsSync(candidate));
  return path === undefined ? undefined : readFileSync(path);
};

type Handler = (request: IncomingMessage, response: ServerResponse, file: Buffer | undefined) => void;

// Serves the build over HTTP as a release, with `handle`, for the length of
// `run`, which is given the base URL and the names asked for.
const serving = async (handle: Handler, run: (base: string, asked: string[]) => Promise<void>): Promise<void> => {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    const name = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname).slice(1);
    asked.push(name);
    handle(request, response, name.includes('/') ? undefined : releaseFile(name));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    assert.ok(address !== null && typeof address === 'object');
    await run(`http://127.0.0.1:${address.port}/`, asked);
  } finally {
    server.closeAllConnections();
    server.close();
  }
};

const plainly: Handler = (_, response, file) => {
  response.statusCode = file === undefined ? 404 : 200;
  response.end(file);
};

describe('the artefact cache', () => {
  it("keeps each build's files in a directory of its own, named by the build", () => {
    const root = temporaryDirectory('chain-cache-');
    const cache = artefactCache(root, { ...quietly, source: nowhere() });
    assert.equal(cache.directory, join(root, ACCOUNT_BUILD_ID));
    assert.ok(readFileSync(join(cache.directory, 'compiler', 'contract-manifest.json')).equals(readFileSync(join(ACCOUNT_BUILD, 'compiler', 'contract-manifest.json'))));
  });

  it('fetches a circuit from a local build once, then reads it from the cache', async () => {
    const root = temporaryDirectory('chain-cache-');
    const cache = artefactCache(root, { ...quietly, source: ACCOUNT_BUILD });
    await cache.ensure([CIRCUIT]);
    assert.ok(sameAsBuild(cache.directory));
    const fetchedAt = statSync(join(cache.directory, FILES[0] ?? '')).mtimeMs;
    await artefactCache(root, { ...quietly, source: nowhere() }).ensure([CIRCUIT]);
    assert.equal(statSync(join(cache.directory, FILES[0] ?? '')).mtimeMs, fetchedAt);
  });

  it('fetches over HTTP, each file under its own name as a release holds it', async () => {
    await serving(plainly, async (base) => {
      const cache = artefactCache(temporaryDirectory('chain-cache-'), { ...quietly, source: base });
      await cache.ensure([CIRCUIT]);
      assert.ok(sameAsBuild(cache.directory));
    });
  });

  it("keeps a URL's query string, as a signed URL needs", async () => {
    const signed: Handler = (request, response, file) => {
      if (new URL(request.url ?? '/', 'http://localhost').searchParams.get('signature') !== 'granted') {
        response.statusCode = 403;
        response.end();
        return;
      }
      plainly(request, response, file);
    };
    await serving(signed, async (base) => {
      const cache = artefactCache(temporaryDirectory('chain-cache-'), { ...quietly, source: `${base}?signature=granted` });
      await cache.ensure([CIRCUIT]);
      assert.ok(sameAsBuild(cache.directory));
    });
  });

  it('refuses a download larger than the manifest says, and keeps nothing', async () => {
    const padded: Handler = (_, response, file) => {
      response.statusCode = file === undefined ? 404 : 200;
      response.end(file === undefined ? undefined : Buffer.concat([file, Buffer.alloc(1)]));
    };
    const root = temporaryDirectory('chain-cache-');
    await serving(padded, async (base) => {
      await assert.rejects(artefactCache(root, { ...quietly, source: base }).ensure([CIRCUIT]), /more than the manifest's \d+ bytes/);
    });
    await assert.rejects(artefactCache(root, { ...quietly, source: nowhere() }).ensure([CIRCUIT]), /not found/);
  });

  it('gives up on a server that stops sending, and keeps nothing', async () => {
    const stalling: Handler = (_, response, file) => {
      if (file === undefined) {
        response.statusCode = 404;
        response.end();
        return;
      }
      response.write(file.subarray(0, 1));
    };
    const root = temporaryDirectory('chain-cache-');
    await serving(stalling, async (base) => {
      await assert.rejects(artefactCache(root, { ...quietly, source: base, stallMs: 200 }).ensure([CIRCUIT]), /no data for 0.2 s/);
    });
    await assert.rejects(artefactCache(root, { ...quietly, source: nowhere() }).ensure([CIRCUIT]), /not found/);
  });

  it("refuses a file that is not this build's, and keeps nothing", async () => {
    const source = temporaryDirectory('chain-source-');
    for (const file of FILES) {
      mkdirSync(join(source, file.split('/')[0] ?? ''), { recursive: true });
      copyFileSync(join(ACCOUNT_BUILD, file), join(source, file));
    }
    const prover = readFileSync(join(source, FILES[0] ?? ''));
    prover[prover.length - 1] = (prover[prover.length - 1] ?? 0) ^ 1;
    writeFileSync(join(source, FILES[0] ?? ''), prover);
    const root = temporaryDirectory('chain-cache-');
    await assert.rejects(artefactCache(root, { ...quietly, source }).ensure([CIRCUIT]), /its SHA-256 is not the manifest's: not this build's file, refused\. Fetch from a source that holds this build\.$/);
    await assert.rejects(artefactCache(root, { ...quietly, source: nowhere() }).ensure([CIRCUIT]), /not found/);
  });

  it("refuses a cache that holds another build's manifest", () => {
    const root = temporaryDirectory('chain-cache-');
    const compiler = join(root, ACCOUNT_BUILD_ID, 'compiler');
    mkdirSync(compiler, { recursive: true });
    writeFileSync(join(compiler, 'contract-manifest.json'), '{}');
    assert.throws(() => artefactCache(root, { ...quietly, source: nowhere() }), (error: unknown) => error instanceof Error && error.message.endsWith(`is another build's, in the cache named for this build: remove ${join(root, ACCOUNT_BUILD_ID)} and run again`));
  });

  it('refuses a relative source and a relative cache', () => {
    assert.throws(() => artefactCache(temporaryDirectory('chain-cache-'), { ...quietly, source: 'managed/Account' }), /an http\(s\) URL or an absolute directory/);
    assert.throws(() => artefactCache('cache', { ...quietly, source: nowhere() }), /must be an absolute path/);
  });

  it('removes the temporary files a killed fetch left, by their age whoever wrote them, and no live one', () => {
    const root = temporaryDirectory('chain-cache-');
    const { directory } = artefactCache(root, { ...quietly, source: ACCOUNT_BUILD });
    mkdirSync(join(directory, 'keys'), { recursive: true });
    // This process's own id among them: a process id can be another's again, or another host's.
    const abandoned = [join(directory, 'keys', `${CIRCUIT}.prover.${process.pid}.0123456789ab.tmp`), join(directory, 'compiler', 'contract-manifest.json.1.0123456789ab.tmp')];
    const live = join(directory, 'keys', `${CIRCUIT}.verifier.1.ba9876543210.tmp`);
    const anHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    for (const path of abandoned) {
      writeFileSync(path, 'partial');
      utimesSync(path, anHourAgo, anHourAgo);
    }
    writeFileSync(live, 'partial');
    artefactCache(root, { ...quietly, source: nowhere() });
    for (const path of abandoned) assert.equal(existsSync(path), false, path);
    assert.equal(existsSync(live), true);
  });

  it('says a refused connection with its reason, and that a rerun retries', async () => {
    // A port nothing listens on: one just given up.
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const address = closed.address();
    assert.ok(address !== null && typeof address === 'object');
    await new Promise((resolve) => closed.close(resolve));
    const base = `http://127.0.0.1:${address.port}/`;
    const cache = artefactCache(temporaryDirectory('chain-cache-'), { ...quietly, source: base });
    await assert.rejects(cache.ensure([CIRCUIT]), (error: unknown) => {
      assert.ok(error instanceof ArtefactFetchError);
      assert.equal(error.message, `could not fetch the proving artefact keys/${CIRCUIT}.prover from ${base}${CIRCUIT}.prover: fetch failed (ECONNREFUSED). Run the command again to retry; what was fetched before is kept.`);
      return true;
    });
  });

  it('names a source it could not reach without the signature in its query', async () => {
    const signed = 'http://127.0.0.1:9/release/?X-Amz-Signature=do-not-show';
    await assert.rejects(artefactCache(temporaryDirectory('chain-cache-'), { ...quietly, source: signed }).ensure([CIRCUIT]), (error: Error) => error instanceof ArtefactFetchError && error.message.includes('http://127.0.0.1:9/release/') && !error.message.includes('do-not-show'));
  });

  it('says a download cut short as one, and keeps nothing', async () => {
    const halved: Handler = (_, response, file) => {
      if (file === undefined) {
        response.statusCode = 404;
        response.end();
        return;
      }
      response.end(file.subarray(0, Math.floor(file.length / 2)));
    };
    const root = temporaryDirectory('chain-cache-');
    await serving(halved, async (base) => {
      await assert.rejects(artefactCache(root, { ...quietly, source: base }).ensure([CIRCUIT]), /got \d+ of the manifest's \d+ bytes/);
    });
    await assert.rejects(artefactCache(root, { ...quietly, source: nowhere() }).ensure([CIRCUIT]), /not found/);
  });

  it('says what it fetches when the file is large, and when it is in', async () => {
    const said: string[] = [];
    await artefactCache(temporaryDirectory('chain-cache-'), { source: ACCOUNT_BUILD, progress: (event) => said.push(describeProgress(event)) }).ensure([CIRCUIT]);
    assert.equal(said.length, 2, said.join('\n'));
    assert.equal(said[0], `  fetching keys/${CIRCUIT}.prover (11 MB), once, from ${ACCOUNT_BUILD}`);
    assert.match(said[1] ?? '', new RegExp(`^  fetched keys/${CIRCUIT}\\.prover in \\d+\\.\\d s$`));
  });

  it('is filled by two caches at once, each keeping the same files', async () => {
    const root = temporaryDirectory('chain-cache-');
    await Promise.all([artefactCache(root, { ...quietly, source: ACCOUNT_BUILD }).ensure([CIRCUIT]), artefactCache(root, { ...quietly, source: ACCOUNT_BUILD }).ensure([CIRCUIT])]);
    assert.ok(sameAsBuild(join(root, ACCOUNT_BUILD_ID)));
  });

  it("fetches from this build's release when no source is named", () => {
    assert.match(ACCOUNT_BUILD_ID, /^[0-9a-f]{16}$/);
    assert.equal(BUILD_RELEASE, `https://github.com/kuiralabs/midnight-account-artifacts/releases/download/build-${ACCOUNT_BUILD_ID}/`);
  });
});

describe("midnight-js's provider over the cache", () => {
  it("lets a failed fetch be told as what happened, not as midnight-js's missing or stale artefacts", async () => {
    await serving(plainly, async (base) => {
      const registry = new ZKConfigRegistry([artefactCache(temporaryDirectory('chain-cache-'), { ...quietly, source: new URL('nothing-here/', base).href }).provider<string>()]);
      const verifierKeyHash = hashVerifierKey(readFileSync(join(ACCOUNT_BUILD, 'keys', `${CIRCUIT}.verifier`)));
      const failure = await registry.get({ contractAddress: 'ab'.repeat(32), circuitId: CIRCUIT, verifierKeyHash } as Parameters<typeof registry.get>[0]).then(
        () => assert.fail('the registry found a key the cache could not fetch'),
        (error: unknown) => error,
      );
      assert.match(failure instanceof Error ? failure.message : '', /missing or stale/);
      const reported = artefactFailureIn(failure);
      assert.ok(reported instanceof ArtefactFetchError);
      assert.match(reported.message, /keys\/deposit_shielded\.verifier from .*: the server answered HTTP 404/);
      const other = new Error('another failure');
      assert.equal(artefactFailureIn(other), other);
    });
  });

  it("refuses a cache whose manifest was changed after it was placed, reading it against this package's", async () => {
    const cache = artefactCache(temporaryDirectory('chain-cache-'), { ...quietly, source: ACCOUNT_BUILD });
    await cache.ensure([CIRCUIT]);
    const manifest = join(cache.directory, 'compiler', 'contract-manifest.json');
    writeFileSync(manifest, `${readFileSync(manifest, 'utf8')}\n`);
    await assert.rejects(cache.provider<string>().getProverKey(CIRCUIT));
  });

  it('fetches only the file a read asks for, once however many ask at once', async () => {
    await serving(plainly, async (base, asked) => {
      const cache = artefactCache(temporaryDirectory('chain-cache-'), { ...quietly, source: base });
      const provider = cache.provider<string>();
      const [first, second] = await Promise.all([provider.getVerifierKey(CIRCUIT), provider.getVerifierKey(CIRCUIT)]);
      assert.deepEqual(asked, [`${CIRCUIT}.verifier`]);
      assert.ok(Buffer.from(first).equals(readFileSync(join(ACCOUNT_BUILD, 'keys', `${CIRCUIT}.verifier`))));
      assert.ok(Buffer.from(second).equals(Buffer.from(first)));
      assert.equal(existsSync(join(cache.directory, 'keys', `${CIRCUIT}.prover`)), false);
    });
  });

  it('serves the prover key and ZKIR it fetched, as compactc built them', async () => {
    const cache = artefactCache(temporaryDirectory('chain-cache-'), { ...quietly, source: ACCOUNT_BUILD });
    const provider = cache.provider<string>();
    assert.ok(Buffer.from(await provider.getProverKey(CIRCUIT)).equals(readFileSync(join(ACCOUNT_BUILD, 'keys', `${CIRCUIT}.prover`))));
    assert.ok(Buffer.from(await provider.getZKIR(CIRCUIT)).equals(readFileSync(join(ACCOUNT_BUILD, 'zkir', `${CIRCUIT}.bzkir`))));
    assert.equal(await provider.getArtifactRuntimeVersion(), JSON.parse(readFileSync(join(ACCOUNT_BUILD, 'compiler', 'contract-manifest.json'), 'utf8'))['runtime-version']);
  });
});

// Where every party's proofs find their artefacts, as the repository's
// profile settles it from the environment when its context is first built.
const artefactsWith = (env: Record<string, string>): Promise<{ readonly artefacts?: string; readonly refusal?: string }> => {
  const environment: NodeJS.ProcessEnv = { ...process.env };
  delete environment.MIDNIGHT_ACCOUNT_ARTEFACTS_DIR;
  delete environment.MIDNIGHT_ACCOUNT_ARTEFACTS_SOURCE;
  Object.assign(environment, env);
  const script = `import(${JSON.stringify(PROFILE)}).then(({ benchContext }) => { const settled = benchContext().artefacts; console.log(typeof settled === 'string' ? settled : settled.directory); }).catch((error) => { console.error(error.message); process.exit(1); })`;
  return new Promise((resolve) => {
    execFile(process.execPath, ['--input-type=module', '-e', script], { env: environment, encoding: 'utf8' }, (error, stdout, stderr) =>
      resolve(error === null ? { artefacts: stdout.trim() } : { refusal: stderr.trim() }),
    );
  });
};

describe('the artefacts a profile proves with', () => {
  it("are this repository's own build when no cache is named", async () => {
    assert.deepEqual(await artefactsWith({}), { artefacts: ACCOUNT_BUILD });
  });

  it('are a cache for this build in the directory named', async () => {
    const root = temporaryDirectory('chain-cache-');
    assert.deepEqual(await artefactsWith({ MIDNIGHT_ACCOUNT_ARTEFACTS_DIR: root, MIDNIGHT_ACCOUNT_ARTEFACTS_SOURCE: nowhere() }), { artefacts: join(root, ACCOUNT_BUILD_ID) });
  });

  it('report the fetch of a large file, as the cache fills', async () => {
    const environment: NodeJS.ProcessEnv = { ...process.env, MIDNIGHT_ACCOUNT_ARTEFACTS_DIR: temporaryDirectory('chain-cache-'), MIDNIGHT_ACCOUNT_ARTEFACTS_SOURCE: ACCOUNT_BUILD };
    const script = `const { benchContext } = await import(${JSON.stringify(PROFILE)}); await benchContext().artefacts.ensure([${JSON.stringify(CIRCUIT)}]);`;
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], { env: environment, encoding: 'utf8' });
    assert.match(stdout, new RegExp(`fetching keys/${CIRCUIT}\\.prover \\(11 MB\\), once, from `));
    assert.match(stdout, new RegExp(`fetched keys/${CIRCUIT}\\.prover in \\d+\\.\\d s`));
  });

  it('refuse a relative cache directory', async () => {
    assert.match((await artefactsWith({ MIDNIGHT_ACCOUNT_ARTEFACTS_DIR: 'cache' })).refusal ?? '', /must be an absolute path/);
  });

  it('refuse a source with no cache to fetch into', async () => {
    assert.match((await artefactsWith({ MIDNIGHT_ACCOUNT_ARTEFACTS_SOURCE: nowhere() })).refusal ?? '', /needs MIDNIGHT_ACCOUNT_ARTEFACTS_DIR/);
  });

  it('are not the SDK\'s concern: its agent session loads whatever the environment', async () => {
    const environment: NodeJS.ProcessEnv = { ...process.env, MIDNIGHT_ACCOUNT_ARTEFACTS_SOURCE: nowhere() };
    delete environment.MIDNIGHT_ACCOUNT_ARTEFACTS_DIR;
    const agent = fileURLToPath(new URL('../src/agent.ts', import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(agent)}); console.log(typeof m.openAgentSession)`], { env: environment, encoding: 'utf8' });
    assert.equal(stdout.trim(), 'function');
  });
});
