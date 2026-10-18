// Which account the scripts act on. Each profile keeps its own records in
// chain/.state/<profile>/ (git-ignored) and its own private-state stores. The
// first account, deployed before profiles existed, is the default profile,
// with its records directly in chain/.state/.
//
//   BENCH_PROFILE=k1 node scripts/deploy.ts k1
//
// A caller that keeps accounts of its own (another wallet's tools, say) names
// a directory outside the repo for all of them with MIDNIGHT_ACCOUNT_STATE_DIR;
// profiles then live under it the same way.
//
// The proving artefacts are the repo's own build. The package as published
// carries none (they are gigabytes), so a caller running from it names a
// directory to cache them in with MIDNIGHT_ACCOUNT_ARTEFACTS_DIR: each file is
// fetched as it is first needed, from this build's release or from
// MIDNIGHT_ACCOUNT_ARTEFACTS_SOURCE, and kept only if it matches this
// package's manifest (artefacts.ts).

import { existsSync, mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ACCOUNT_BUILD } from './account.ts';
import { type ArtefactCache, artefactCache } from './artefacts.ts';
import type { ProviderPaths } from './providers.ts';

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
  mkdirSync(STATE_DIR, { recursive: true });
};

// A private-state store name for this profile.
const profileStore = (base: string): string => (PROFILE === undefined ? base : `${base}-${PROFILE}`);

const KEYS = 'keys';

// The proving artefacts every party proves with: a cache in the directory the
// caller names, else this package's own build, if it holds them. Settled the
// first time a party proves, not on import, so a caller that brings its own
// paths (a connector with a cache of its own) imports this freely.
const artefactsFromEnvironment = (): string | ArtefactCache => {
  const directory = process.env.MIDNIGHT_ACCOUNT_ARTEFACTS_DIR;
  const source = process.env.MIDNIGHT_ACCOUNT_ARTEFACTS_SOURCE;
  if (directory === undefined) {
    if (source !== undefined) throw new Error('MIDNIGHT_ACCOUNT_ARTEFACTS_SOURCE needs MIDNIGHT_ACCOUNT_ARTEFACTS_DIR: name the directory to cache the proving artefacts in');
    if (!existsSync(join(ACCOUNT_BUILD, KEYS))) throw new Error('this build of the account carries no proving keys: name a directory to cache them in with MIDNIGHT_ACCOUNT_ARTEFACTS_DIR');
    return ACCOUNT_BUILD;
  }
  if (!isAbsolute(directory)) throw new Error(`MIDNIGHT_ACCOUNT_ARTEFACTS_DIR must be an absolute path: ${JSON.stringify(directory)}`);
  return artefactCache(directory, source === undefined ? {} : { source });
};

let settled: string | ArtefactCache | undefined;
export const artefacts = (): string | ArtefactCache => (settled ??= artefactsFromEnvironment());

// Each party's providers for this profile.
const pathsFor = (base: string): ProviderPaths => ({
  store: profileStore(base),
  get artefacts() {
    return artefacts();
  },
});
export const OWNER_PATHS = pathsFor('midnight-bench-account');
export const AGENT_PATHS = pathsFor('midnight-bench-agent');
export const PAYEE_PATHS = pathsFor('midnight-bench-payee');
