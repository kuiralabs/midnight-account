// The proving keys over HTTP, for a page: each file of this package's build
// fetched from a base URL as midnight-js first asks for it (compactc's
// layout: keys/<circuit>.prover and .verifier, zkir/<circuit>.bzkir), and
// checked against the build's own manifest, which this module carries, so a
// file of another build, or a changed one, is refused whatever served it.
// The build is the one for the application's runtime (src/build.ts).
// With a Cache Storage cache, a file fetched once is read from there after,
// and checked again each time it is read. The Node counterpart, a directory
// and a cache on disk, is artefacts.ts.

import { hexOf, sha256 } from '@kuiralabs/midnight-account';
import { type ProverKey, type VerifierKey, type ZKIR, ZKConfigProvider, createProverKey, createVerifierKey, createZKIR } from '@midnight-ntwrk/midnight-js-types';
import rcManifest from '../managed/Account/compiler/contract-manifest.json' with { type: 'json' };
import stagenetManifest from '../managed/AccountStagenet/compiler/contract-manifest.json' with { type: 'json' };
import { ACCOUNT_BUILD_NAME } from './build.ts';
import type { KeySource } from './context.ts';
import { ArtefactFetchError } from './errors.ts';

const KEYS = 'keys';
const ZKIR_DIRECTORY = 'zkir';
const PROVER = '.prover';
const VERIFIER = '.verifier';
const ZKIR = '.bzkir';

// compactc's manifest: per directory, each file's size and SHA-256.
type ManifestFile = { readonly type: 'file'; readonly size: number; readonly hash: string };
// The manifest of the build this process runs (src/build.ts).
const MANIFEST: Readonly<Record<string, unknown>> = ACCOUNT_BUILD_NAME === 'AccountStagenet' ? stagenetManifest : rcManifest;
const RUNTIME_VERSION = MANIFEST['runtime-version'];
const CIRCUIT_NAME = /^[A-Za-z0-9_]+$/;

const entryOf = (directory: string, name: string): ManifestFile | undefined => {
  const listing = MANIFEST[directory];
  if (typeof listing !== 'object' || listing === null) return undefined;
  const entry: unknown = (listing as Record<string, unknown>)[name];
  return typeof entry === 'object' && entry !== null && (entry as ManifestFile).type === 'file' ? (entry as ManifestFile) : undefined;
};

// The bytes, if they are the file the build's manifest certifies.
const certified = (directory: string, name: string, bytes: Uint8Array): Uint8Array => {
  const entry = entryOf(directory, name);
  if (entry === undefined) throw new ArtefactFetchError(`the build's manifest certifies no ${directory}/${name}`);
  if (bytes.length !== entry.size) throw new ArtefactFetchError(`${directory}/${name} failed its integrity check: ${bytes.length} bytes, not ${entry.size}`);
  if (hexOf(sha256(bytes)) !== entry.hash) throw new ArtefactFetchError(`${directory}/${name} failed its integrity check: not the build's file`);
  return bytes;
};

// The cache a page keeps fetched files in: Cache Storage's, or none.
export type KeyCache = { readonly match: (url: string) => Promise<Response | undefined>; readonly put: (url: string, response: Response) => Promise<void> };

export type FetchedKeysOptions = {
  // Where the build's files are served from, compactc's layout under it.
  readonly from: string;
  readonly cache?: KeyCache;
  readonly fetch?: typeof fetch;
};

const withSlash = (url: string): string => (url.endsWith('/') ? url : `${url}/`);

class FetchedZkConfigProvider<K extends string> extends ZKConfigProvider<K> {
  readonly #from: string;
  readonly #cache: KeyCache | undefined;
  readonly #fetch: typeof fetch;

  constructor({ from, cache, fetch: fetching = (input, init) => fetch(input, init) }: FetchedKeysOptions) {
    super();
    this.#from = withSlash(from);
    this.#cache = cache;
    this.#fetch = fetching;
  }

  override async getArtifactRuntimeVersion(): Promise<string> {
    if (typeof RUNTIME_VERSION !== 'string') throw new ArtefactFetchError("the build's manifest names no runtime version");
    return RUNTIME_VERSION;
  }

  async #read(directory: string, circuitId: K, extension: string): Promise<Uint8Array> {
    if (!CIRCUIT_NAME.test(circuitId)) throw new ArtefactFetchError(`not a circuit's name: ${JSON.stringify(circuitId)}`);
    const relativePath = `${directory}/${circuitId}${extension}`;
    const url = `${this.#from}${relativePath}`;
    let response = await this.#cache?.match(url);
    if (response === undefined) {
      try {
        response = await this.#fetch(url);
      } catch (cause) {
        throw new ArtefactFetchError(`could not fetch the proving artefact ${relativePath} from ${this.#from}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
      }
      if (!response.ok) throw new ArtefactFetchError(`could not fetch the proving artefact ${relativePath} from ${this.#from}: HTTP ${response.status}`);
      await this.#cache?.put(url, response.clone());
    }
    return certified(directory, `${circuitId}${extension}`, new Uint8Array(await response.arrayBuffer()));
  }

  async getProverKey(circuitId: K): Promise<ProverKey> {
    return createProverKey(await this.#read(KEYS, circuitId, PROVER));
  }

  async getVerifierKey(circuitId: K): Promise<VerifierKey> {
    return createVerifierKey(await this.#read(KEYS, circuitId, VERIFIER));
  }

  async getZKIR(circuitId: K): Promise<ZKIR> {
    return createZKIR(await this.#read(ZKIR_DIRECTORY, circuitId, ZKIR));
  }
}

export const fetchedKeys = (options: FetchedKeysOptions): KeySource => ({ provider: <K extends string>() => new FetchedZkConfigProvider<K>(options) });
