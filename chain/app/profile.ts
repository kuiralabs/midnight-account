// Which account the repository's scripts act on, and the context they act
// in: the application side of this repository, which uses the SDK as any
// application does. Each profile keeps its own records in chain/.state/<profile>/
// (git-ignored) and its own private-state stores. The first account, deployed
// before profiles existed, is the default profile, with its records directly
// in chain/.state/.
//
//   BENCH_PROFILE=k1 node scripts/deploy.ts k1
//
// A caller that keeps accounts of its own names a directory outside the repo
// for all of them with MIDNIGHT_ACCOUNT_STATE_DIR; profiles then live under it
// the same way.
//
// The proving artefacts are the repo's own build. The package as published
// carries none (they are gigabytes), so a caller running from it names a
// directory to cache them in with MIDNIGHT_ACCOUNT_ARTEFACTS_DIR: each file is
// fetched as it is first needed, from this build's release or from
// MIDNIGHT_ACCOUNT_ARTEFACTS_SOURCE, and kept only if it matches this
// package's manifest (src/artefacts.ts).

import { existsSync, mkdirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ACCOUNT_BUILD } from '../src/account.ts';
import { artefactCache } from '../src/artefacts.ts';
import { type AccountContext, type ArtefactSource, accountContext } from '../src/context.ts';
import type { OwnerDevice } from '../src/device.ts';
import { directoryDeviceKeys, directoryOwnerStore } from '../src/directoryStore.ts';
import { type ProgressListener, describeProgress } from '../src/progress.ts';
import type { PrivateStateLocation } from '../src/providers.ts';
import { LOCALNET_NETWORK } from './localnet.ts';

// A profile name is a plain directory name, so it can neither escape
// .state/ nor alias the default profile's directory.
const PROFILE_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

const profileFromEnvironment = (): string | undefined => {
  const name = process.env.BENCH_PROFILE;
  if (name === undefined) return undefined;
  if (!PROFILE_NAME.test(name)) throw new Error(`BENCH_PROFILE must be lowercase letters, digits and hyphens, up to 32: ${JSON.stringify(name)}`);
  return name;
};

export const PROFILE: string | undefined = profileFromEnvironment();

const stateRootFromEnvironment = (): URL | undefined => {
  const directory = process.env.MIDNIGHT_ACCOUNT_STATE_DIR;
  if (directory === undefined) return undefined;
  if (!isAbsolute(directory)) throw new Error(`MIDNIGHT_ACCOUNT_STATE_DIR must be an absolute path: ${JSON.stringify(directory)}`);
  return pathToFileURL(directory.endsWith('/') ? directory : `${directory}/`);
};

const STATE_ROOT = stateRootFromEnvironment() ?? new URL('../.state/', import.meta.url);
export const STATE_DIR = PROFILE === undefined ? STATE_ROOT : new URL(`${PROFILE}/`, STATE_ROOT);

export const stateFile = (name: string): URL => new URL(name, STATE_DIR);

export const ensureStateDir = (): void => {
  mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
};

// The owner's records, and the owner's device beside them, in the profile's directory.
export const OWNER_STORE = directoryOwnerStore(fileURLToPath(STATE_DIR));
export const OWNER_KEYS = directoryDeviceKeys(fileURLToPath(STATE_DIR));

// The SDK's progress, printed as it comes.
const printProgress: ProgressListener = (event) => console.log(describeProgress(event));

// A private-state store name for this profile.
const profileStore = (base: string): string => (PROFILE === undefined ? base : `${base}-${PROFILE}`);

// Where midnight-js keeps every party's private state: the LevelDB directory
// it has always used, under the working directory the scripts (or the
// program driving them) run in, readable by its owner alone.
const PRIVATE_STATE_DATABASE = resolve('midnight-level-db');

// The password every store so far was encrypted with: testkit-js's own,
// public in its source and in this one, so it protects nothing a reader of
// this machine's files cannot read. It stays for the stores that exist, which
// are read back with it; an application of its own names a secret password.
const LEGACY_STORE_PASSWORD = 'Answer to the Ultimate Question of Life, the Universe, and Everything!';

const locationFor = (base: string): PrivateStateLocation => ({ database: PRIVATE_STATE_DATABASE, store: profileStore(base), password: () => LEGACY_STORE_PASSWORD });
export const OWNER_LOCATION = locationFor('midnight-bench-account');
export const AGENT_LOCATION = locationFor('midnight-bench-agent');
export const PAYEE_LOCATION = locationFor('midnight-bench-payee');

const KEYS = 'keys';

// The proving artefacts every party proves with: a cache in the directory the
// caller names, else this package's own build, if it holds them.
const artefactsFromEnvironment = (): ArtefactSource => {
  const directory = process.env.MIDNIGHT_ACCOUNT_ARTEFACTS_DIR;
  const source = process.env.MIDNIGHT_ACCOUNT_ARTEFACTS_SOURCE;
  if (directory === undefined) {
    if (source !== undefined) throw new Error('MIDNIGHT_ACCOUNT_ARTEFACTS_SOURCE needs MIDNIGHT_ACCOUNT_ARTEFACTS_DIR: name the directory to cache the proving artefacts in');
    if (!existsSync(join(ACCOUNT_BUILD, KEYS))) throw new Error('this build of the account carries no proving keys: name a directory to cache them in with MIDNIGHT_ACCOUNT_ARTEFACTS_DIR');
    return ACCOUNT_BUILD;
  }
  if (!isAbsolute(directory)) throw new Error(`MIDNIGHT_ACCOUNT_ARTEFACTS_DIR must be an absolute path: ${JSON.stringify(directory)}`);
  return artefactCache(directory, { progress: printProgress, ...(source === undefined ? {} : { source }) });
};

// The context the scripts act in: the local network, the artefacts above,
// and the SDK's progress printed. Built the first time a script needs it, so
// a module that only names the profile's paths needs no artefacts; the
// private-state database is made then too, readable by its owner alone.
let context: AccountContext | undefined;
export const benchContext = (): AccountContext => {
  if (context === undefined) {
    mkdirSync(PRIVATE_STATE_DATABASE, { recursive: true, mode: 0o700 });
    context = accountContext({ network: LOCALNET_NETWORK, artefacts: artefactsFromEnvironment(), progress: printProgress });
  }
  return context;
};

// The owner's device, which the profile's records name.
export const ownerDevice = (): OwnerDevice => {
  const device = OWNER_KEYS.read();
  if (device === undefined) throw new Error(`${fileURLToPath(STATE_DIR)} holds no owner device: deploy an account first`);
  return device;
};
