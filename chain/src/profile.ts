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
// carries none (they are hundreds of megabytes), so a caller running from it
// names a directory holding them with MIDNIGHT_ACCOUNT_ARTEFACTS_DIR, laid out
// as compactc's output; its manifest must be this package's own.

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ACCOUNT_BUILD } from './account.ts';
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

const MANIFEST = join('compiler', 'contract-manifest.json');
const KEYS = 'keys';

// The proving artefacts every party proves with: the directory the caller
// names, if its build is this package's, else this package's own build, if it
// holds them.
const artefactsFromEnvironment = (): string => {
  const directory = process.env.MIDNIGHT_ACCOUNT_ARTEFACTS_DIR;
  if (directory === undefined) {
    if (!existsSync(join(ACCOUNT_BUILD, KEYS))) throw new Error('this build of the account carries no proving keys: name a directory holding them with MIDNIGHT_ACCOUNT_ARTEFACTS_DIR');
    return ACCOUNT_BUILD;
  }
  if (!isAbsolute(directory)) throw new Error(`MIDNIGHT_ACCOUNT_ARTEFACTS_DIR must be an absolute path: ${JSON.stringify(directory)}`);
  const manifest = join(directory, MANIFEST);
  if (!existsSync(manifest)) throw new Error(`MIDNIGHT_ACCOUNT_ARTEFACTS_DIR holds no ${MANIFEST}: ${directory}`);
  if (!readFileSync(manifest).equals(readFileSync(join(ACCOUNT_BUILD, MANIFEST)))) throw new Error(`MIDNIGHT_ACCOUNT_ARTEFACTS_DIR holds another build of the account than this package's: ${directory}`);
  return directory;
};

export const ARTEFACTS = artefactsFromEnvironment();

// Each party's providers for this profile.
const pathsFor = (base: string): ProviderPaths => ({ store: profileStore(base), artefacts: ARTEFACTS });
export const OWNER_PATHS = pathsFor('midnight-bench-account');
export const AGENT_PATHS = pathsFor('midnight-bench-agent');
export const PAYEE_PATHS = pathsFor('midnight-bench-payee');
