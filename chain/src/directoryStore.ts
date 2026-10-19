// The SDK's owner store over a directory the application names: owner.json
// and roster.json, the layout every account so far was made with, so the
// records of accounts made by mn and by the bench open unchanged. Each file
// is replaced atomically (written beside it, then renamed over it) and is
// readable by its owner alone.

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Clock, systemClock } from './context.ts';
import { EMPTY_ROSTER, type OwnerRecord, type OwnerStore, type Roster, type RosterEntry } from './ownerStore.ts';

const OWNER_FILE = 'owner.json';
const ROSTER_FILE = 'roster.json';
const SET_ASIDE_PREFIX = 'owner.unlanded-';
const TEMPORARY_SUFFIX = '.writing';
const FILE_MODE = 0o600;
const DIRECTORY_MODE = 0o700;

export type DirectoryStoreOptions = { readonly clock?: Clock };


export const directoryOwnerStore = (directory: string, { clock = systemClock }: DirectoryStoreOptions = {}): OwnerStore => {
  const ownerFile = join(directory, OWNER_FILE);
  const rosterFile = join(directory, ROSTER_FILE);

  const replace = (file: string, value: unknown): void => {
    mkdirSync(directory, { recursive: true, mode: DIRECTORY_MODE });
    const temporary = `${file}${TEMPORARY_SUFFIX}`;
    writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: FILE_MODE });
    renameSync(temporary, file);
  };

  return {
    readOwner: () => (existsSync(ownerFile) ? (JSON.parse(readFileSync(ownerFile, 'utf8')) as OwnerRecord) : undefined),
    writeOwner: (record) => replace(ownerFile, record),
    ownerWrittenAt: () => (existsSync(ownerFile) ? statSync(ownerFile).mtime : undefined),
    setAsideOwner: () => {
      const keptAt = join(directory, `${SET_ASIDE_PREFIX}${clock().getTime()}.json`);
      renameSync(ownerFile, keptAt);
      return keptAt;
    },
    readRoster: (): Roster => {
      if (!existsSync(rosterFile)) return EMPTY_ROSTER;
      const stored: Roster | readonly RosterEntry[] = JSON.parse(readFileSync(rosterFile, 'utf8'));
      // The roster was a bare list of entries before it recorded owed rotations.
      return Array.isArray(stored) ? { entries: stored } : (stored as Roster);
    },
    writeRoster: (roster) => replace(rosterFile, roster),
  };
};
