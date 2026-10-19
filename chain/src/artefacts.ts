// The account's proving artefacts for a client of this package, which ships
// none (a proving key is up to a quarter of a gigabyte): fetched one circuit's
// file at a time, when midnight-js first asks for it, into a cache kept per
// build, and kept only when it matches this package's manifest.
//
// The trust chain: the manifest this package carries (compactc's, beside the
// compiled contract) lists a SHA-256 and a size for every key and ZKIR file. A
// fetched file is kept only if it matches, so a key is as trusted as this
// package, wherever it came from. The cache is laid out as compactc's output,
// manifest included, so midnight-js's own provider checks every file again as
// it reads it, against that manifest pinned by its hash. A wrong proving key
// could not spend anything anyway: the node verifies every proof against the
// verifier key the account holds on chain.
//
// Where from: the build's release in kuiralabs/midnight-account-artifacts by
// default, or a source the caller names:
// - an http(s) URL laid out as a release, every file under its own name
//   (<source>/<circuit>.prover, .verifier, .bzkir). Its query string is kept
//   for every file, so a URL signed for the whole prefix works; one signed for
//   a single object cannot.
// - an absolute directory (or file: URL) laid out as compactc's output
//   (<source>/keys/<circuit>.prover, ...), as a local build of the contract is.

import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { NodeZkConfigProvider } from '@midnight-ntwrk/midnight-js-node-zk-config-provider';
import { type ProverKey, type VerifierKey, type ZKIR, ZKConfigProvider } from '@midnight-ntwrk/midnight-js-types';
import { ACCOUNT_BUILD } from './account.ts';
import { type ProgressListener, ignoreProgress } from './progress.ts';
import { systemClock } from './context.ts';
import { shownUrl } from './urls.ts';

// Where each build's release is: its tag is `build-` and the build's id.
const ARTEFACT_RELEASES = 'https://github.com/kuiralabs/midnight-account-artifacts/releases/download/';

// A fetch is abandoned when no bytes arrive for this long.
const FETCH_STALL_MS = 60_000;
// A temporary file untouched for this many stall periods is a dead fetch's:
// a live one writes at least once a period, or gives up.
const ABANDONED_AFTER_STALLS = 2;
// A file this large is said as it is fetched, and once it is in: it can take minutes.
const SAID_FROM_BYTES = 1_000_000;
const BYTES_PER_MB = 1_000_000;
const MS_PER_S = 1000;
// A build's id: this many hex digits of its manifest's SHA-256.
const BUILD_ID_HEX_DIGITS = 16;

const KEYS = 'keys';
const ZKIR_DIRECTORY = 'zkir';
const COMPILER = 'compiler';
const MANIFEST = 'contract-manifest.json';
const CONTRACT_INFO = 'contract-info.json';
const ARTEFACT_DIRECTORIES = [KEYS, ZKIR_DIRECTORY] as const;
type ArtefactDirectory = (typeof ARTEFACT_DIRECTORIES)[number];

type FileEntry = { readonly type: 'file'; readonly size: number; readonly hash: string };
type Manifest = { readonly [directory in ArtefactDirectory]: Readonly<Record<string, FileEntry | { readonly type: 'directory' }>> };

const manifestBytes = (): Buffer => readFileSync(join(ACCOUNT_BUILD, COMPILER, MANIFEST));
const MANIFEST_SHA256 = createHash('sha256').update(manifestBytes()).digest('hex');

// This package's build of the account, by the hash of its manifest.
export const ACCOUNT_BUILD_ID = MANIFEST_SHA256.slice(0, BUILD_ID_HEX_DIGITS);

// This build's release, the source when none is named.
export const BUILD_RELEASE = `${ARTEFACT_RELEASES}build-${ACCOUNT_BUILD_ID}/`;

const MANIFEST_ENTRIES: Manifest = JSON.parse(manifestBytes().toString('utf8'));

const entryOf = (directory: ArtefactDirectory, name: string): FileEntry => {
  const entry = MANIFEST_ENTRIES[directory][name];
  if (entry?.type !== 'file') throw new Error(`this build of the account has no ${directory}/${name}`);
  return entry;
};

// The files midnight-js reads to prove a circuit, or to check one's key.
type ArtefactFile = readonly [ArtefactDirectory, string];
const proverKeyFile = (circuit: string): ArtefactFile => [KEYS, `${circuit}.prover`];
const verifierKeyFile = (circuit: string): ArtefactFile => [KEYS, `${circuit}.verifier`];
const zkirFile = (circuit: string): ArtefactFile => [ZKIR_DIRECTORY, `${circuit}.bzkir`];

const hasCode = (error: unknown, code: string): boolean => error instanceof Error && 'code' in error && error.code === code;

// A fetch that failed: what midnight-js is told when a file can't be had.
export class ArtefactFetchError extends Error {
  override readonly name = 'ArtefactFetchError';
}

// The error to report for `error`. midnight-js looks a contract's circuit up
// by first reading its verifier key, and takes any failure to read it for the
// circuit's absence: a cache that could not fetch the key is then said to be
// "missing or stale", the fetch's own error kept only as a cause. The cache
// is the only source, so that failure is what happened.
export const artefactFailureIn = (error: unknown): unknown => {
  if (!(error instanceof Error) || error.name !== 'ZKArtifactNotFoundError' || !('suppressedErrors' in error) || !Array.isArray(error.suppressedErrors)) return error;
  return error.suppressedErrors.find((suppressed) => suppressed instanceof ArtefactFetchError) ?? error;
};

// A temporary file beside `path`, unique to the process and the fetch.
const TEMPORARY_RANDOM_BYTES = 6;
const temporaryPath = (path: string): string => `${path}.${process.pid}.${randomBytes(TEMPORARY_RANDOM_BYTES).toString('hex')}.tmp`;
const TEMPORARY_NAME = new RegExp(`\\.\\d+\\.[0-9a-f]{${TEMPORARY_RANDOM_BYTES * 2}}\\.tmp$`);

// Removes a file another process may be removing at the same moment.
const removeIfThere = (path: string): void => {
  try {
    unlinkSync(path);
  } catch (cause) {
    if (!hasCode(cause, 'ENOENT')) throw cause;
  }
};

const sizeOf = (path: string): number | undefined => {
  try {
    return statSync(path).size;
  } catch (cause) {
    if (hasCode(cause, 'ENOENT')) return undefined;
    throw cause;
  }
};

const sha256Of = async (path: string): Promise<string> => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
};

const matches = async (path: string, entry: FileEntry): Promise<boolean> => sizeOf(path) === entry.size && (await sha256Of(path)) === entry.hash;

// A whole file that is not the manifest's: fetching it again gets the same.
class NotThisBuildsFile extends Error {}

// Throws when a fetched file is not the manifest's: cut short, or another file.
const checkFetched = async (path: string, entry: FileEntry): Promise<void> => {
  const size = sizeOf(path) ?? 0;
  if (size !== entry.size) throw new Error(`got ${size} of the manifest's ${entry.size} bytes`);
  if ((await sha256Of(path)) !== entry.hash) throw new NotThisBuildsFile("its SHA-256 is not the manifest's: not this build's file, refused");
};

// What failed, with the system's own reason (fetch says only "fetch failed").
const reasonOf = (cause: unknown): string => {
  if (!(cause instanceof Error)) return String(cause);
  if (!(cause.cause instanceof Error)) return cause.message;
  return `${cause.message} (${'code' in cause.cause ? String(cause.cause.code) : cause.cause.message})`;
};

type Source = { readonly kind: 'url'; readonly base: URL } | { readonly kind: 'directory'; readonly path: string };

const sourceOf = (source: string): Source => {
  if (/^https?:\/\//.test(source)) return { kind: 'url', base: new URL(source) };
  const path = source.startsWith('file://') ? fileURLToPath(source) : source;
  if (!isAbsolute(path)) throw new Error(`the source of the proving artefacts must be an http(s) URL or an absolute directory, not ${JSON.stringify(source)}`);
  return { kind: 'directory', path };
};

// `name` under the base URL's path, keeping its query string.
const urlOf = (base: URL, name: string): URL => {
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/?$/, '/')}${name}`;
  return url;
};

// Streams `url` into `temporary`, refusing more bytes than the manifest's size
// and giving up when the server stalls for `stallMs`. The request is aborted
// once done either way, so a refused response's body never holds a socket open.
const download = async (url: URL, temporary: string, entry: FileEntry, stallMs: number): Promise<void> => {
  const controller = new AbortController();
  const stall = setTimeout(() => controller.abort(new Error(`no data for ${stallMs / 1000} s`)), stallMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    const body = response.body;
    if (!response.ok || body === null) throw new Error(`the server answered HTTP ${response.status}`);
    let received = 0;
    await pipeline(async function* () {
      for await (const chunk of body) {
        received += chunk.length;
        if (received > entry.size) throw new Error(`more than the manifest's ${entry.size} bytes`);
        stall.refresh();
        yield chunk;
      }
    }, createWriteStream(temporary));
  } finally {
    clearTimeout(stall);
    controller.abort();
  }
};

// A cache of one build's artefacts, filled from `source` as files are asked for.
export type ArtefactCache = {
  // The cache directory, laid out as compactc's output.
  readonly directory: string;
  // Makes sure every file midnight-js reads for these circuits is cached and
  // matches the manifest, fetching what is missing.
  readonly ensure: (circuits: readonly string[]) => Promise<void>;
  // midnight-js's artefact provider over the cache, fetching on demand.
  readonly provider: <K extends string>() => ZKConfigProvider<K>;
};

export type ArtefactCacheOptions = {
  // Where missing files are fetched from: this build's release by default.
  readonly source?: string;
  readonly stallMs?: number;
  // Where a large file's fetch is reported, as it starts and once it is in.
  readonly progress?: ProgressListener;
};

// The cache for this build under `root` (its own directory there, named by the
// build's id, so two builds' files never mix): the manifest is placed in it,
// and what a killed fetch left is removed.
export const artefactCache = (root: string, { source = BUILD_RELEASE, stallMs = FETCH_STALL_MS, progress = ignoreProgress }: ArtefactCacheOptions = {}): ArtefactCache => {
  if (!isAbsolute(root)) throw new Error(`the proving artefacts' cache must be an absolute path, not ${JSON.stringify(root)}`);
  const from = sourceOf(source);
  const directory = join(root, ACCOUNT_BUILD_ID);
  placeCompilerFiles(directory);
  removeAbandoned(directory, ABANDONED_AFTER_STALLS * Math.max(stallMs, FETCH_STALL_MS));

  // One fetch per file at a time: a second ask waits for the first.
  const inFlight = new Map<string, Promise<void>>();
  const ensureFile = ([folder, name]: ArtefactFile): Promise<void> => {
    const relative = `${folder}/${name}`;
    const running = inFlight.get(relative);
    if (running !== undefined) return running;
    const fetching = (async () => {
      const target = join(directory, folder, name);
      const entry = entryOf(folder, name);
      if (!(await matches(target, entry))) await fetchInto(from, folder, name, target, entry, stallMs, progress);
    })().finally(() => inFlight.delete(relative));
    inFlight.set(relative, fetching);
    return fetching;
  };

  const ensure = async (circuits: readonly string[]): Promise<void> => {
    for (const circuit of circuits) for (const file of [proverKeyFile(circuit), verifierKeyFile(circuit), zkirFile(circuit)]) await ensureFile(file);
  };

  const provider = <K extends string>(): ZKConfigProvider<K> =>
    new FetchingZkConfigProvider<K>(new NodeZkConfigProvider<K>(directory, { expectedManifestHash: MANIFEST_SHA256 }), ensureFile);
  return { directory, ensure, provider };
};

// midnight-js's provider over the cache, each file fetched before it is read.
class FetchingZkConfigProvider<K extends string> extends ZKConfigProvider<K> {
  private readonly cached: NodeZkConfigProvider<K>;
  private readonly ensureFile: (file: ArtefactFile) => Promise<void>;

  constructor(cached: NodeZkConfigProvider<K>, ensureFile: (file: ArtefactFile) => Promise<void>) {
    super();
    this.cached = cached;
    this.ensureFile = ensureFile;
  }

  override getArtifactRuntimeVersion(): Promise<string> {
    return this.cached.getArtifactRuntimeVersion();
  }

  async getProverKey(circuitId: K): Promise<ProverKey> {
    await this.ensureFile(proverKeyFile(circuitId));
    return this.cached.getProverKey(circuitId);
  }

  async getVerifierKey(circuitId: K): Promise<VerifierKey> {
    await this.ensureFile(verifierKeyFile(circuitId));
    return this.cached.getVerifierKey(circuitId);
  }

  async getZKIR(circuitId: K): Promise<ZKIR> {
    await this.ensureFile(zkirFile(circuitId));
    return this.cached.getZKIR(circuitId);
  }
}

// Writes this build's compiler files into the cache, atomically, unless the
// same ones are there; a cache holding another build's is refused.
const placeCompilerFiles = (directory: string): void => {
  mkdirSync(join(directory, COMPILER), { recursive: true });
  for (const name of [MANIFEST, CONTRACT_INFO]) {
    const ours = readFileSync(join(ACCOUNT_BUILD, COMPILER, name));
    const target = join(directory, COMPILER, name);
    if (existsSync(target)) {
      if (readFileSync(target).equals(ours)) continue;
      throw new Error(`${target} is another build's, in the cache named for this build: remove ${directory} and run again`);
    }
    const temporary = temporaryPath(target);
    writeFileSync(temporary, ours);
    renameSync(temporary, target);
  }
};

// Removes the temporary files of fetches that died (killed mid-download):
// those untouched for `abandonedAfterMs`. Their age says so whichever process,
// host or container wrote them; a live fetch's own are left alone.
const removeAbandoned = (directory: string, abandonedAfterMs: number): void => {
  for (const folder of [...ARTEFACT_DIRECTORIES, COMPILER]) {
    const path = join(directory, folder);
    if (!existsSync(path)) continue;
    for (const name of readdirSync(path)) {
      if (!TEMPORARY_NAME.test(name)) continue;
      const file = join(path, name);
      try {
        if (systemClock().getTime() - statSync(file).mtimeMs > abandonedAfterMs) removeIfThere(file);
      } catch (cause) {
        if (!hasCode(cause, 'ENOENT')) throw cause;
      }
    }
  }
};

// Moves a checked file into place. Another process may have placed the same
// file there first: where the system refuses to replace it (Windows, while it
// is open), the file in place is kept if it is the manifest's.
const placeFile = async (temporary: string, target: string, entry: FileEntry): Promise<void> => {
  try {
    renameSync(temporary, target);
  } catch (cause) {
    if (!(await matches(target, entry))) throw cause;
  }
};

// Fetches one file to a temporary path beside `target`, checks it against its
// manifest entry, and only then moves it into place. A URL serves it under its
// own name, a directory under its compactc directory.
const fetchInto = async (source: Source, folder: ArtefactDirectory, name: string, target: string, entry: FileEntry, stallMs: number, progress: ProgressListener): Promise<void> => {
  mkdirSync(dirname(target), { recursive: true });
  const temporary = temporaryPath(target);
  const from = source.kind === 'url' ? urlOf(source.base, name).href : join(source.path, folder, name);
  const shownFrom = source.kind === 'url' ? shownUrl(from) : from;
  const isSaid = entry.size >= SAID_FROM_BYTES;
  const startedAt = performance.now();
  if (isSaid) progress({ kind: 'artefact-fetching', file: `${folder}/${name}`, megabytes: Math.round(entry.size / BYTES_PER_MB), from: source.kind === 'url' ? source.base.host : source.path });
  try {
    if (source.kind === 'url') {
      await download(new URL(from), temporary, entry, stallMs);
    } else {
      if (!existsSync(from)) throw new Error('not found');
      await copyFile(from, temporary);
    }
    await checkFetched(temporary, entry);
    await placeFile(temporary, target, entry);
  } catch (cause) {
    const remedy = cause instanceof NotThisBuildsFile ? 'Fetch from a source that holds this build' : 'Run the command again to retry; what was fetched before is kept';
    throw new ArtefactFetchError(`could not fetch the proving artefact ${folder}/${name} from ${shownFrom}: ${reasonOf(cause)}. ${remedy}.`, { cause });
  } finally {
    removeIfThere(temporary);
  }
  if (isSaid) progress({ kind: 'artefact-fetched', file: `${folder}/${name}`, seconds: (performance.now() - startedAt) / MS_PER_S });
};
