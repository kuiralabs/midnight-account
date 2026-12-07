// The SDK's stores over a directory the application names: owner.json and
// roster.json, the layout every account so far was made with, so the records
// of accounts made by earlier versions of mn open unchanged. owner.json also
// holds the owner device's secret, as it always has; the owner store reads
// and writes the account's records around it, and the device keys read and
// write the device beside them.
//
// Each file is replaced durably: written to a temporary file of its own,
// flushed to disk, renamed over the old one, and the directory flushed, so a
// crash or a power loss leaves the old file or the new one, never a part of
// either. Every file is readable by its owner alone; a directory the store
// creates is too.

import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { Arm } from '@kuiralabs/midnight-account';
import { type Clock, systemClock } from './context.ts';
import { type LocalOwnerDevice, type OwnerDevice, ownerDeviceFromSecret } from './device.ts';
import { EMPTY_ROSTER, type OwnerRecord, type OwnerStore, type Roster, type RosterEntry } from './ownerStore.ts';

const OWNER_FILE = 'owner.json';
const ROSTER_FILE = 'roster.json';
const SET_ASIDE_PREFIX = 'owner.unlanded-';
const TEMPORARY_SUFFIX = '.writing-';
const TEMPORARY_ID_BYTES = 8;
const FILE_MODE = 0o600;
const DIRECTORY_MODE = 0o700;

// owner.json as it is kept: the account's records, and the device beside
// them. `deviceArm` is v1 when absent; `deviceSk` is a decimal JubJub scalar
// on v1 and 32 bytes of hex on k1.
type OwnerFile = Partial<OwnerRecord> & { readonly deviceArm?: Arm; readonly deviceSk?: string };

const readJson = <T>(file: string): T | undefined => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : undefined);

// Replaces `file` in `directory` with `value` as JSON, durably, readable by its owner alone.
export const replaceFile = (directory: string, file: string, value: unknown): void => {
  mkdirSync(directory, { recursive: true, mode: DIRECTORY_MODE });
  const temporary = `${file}${TEMPORARY_SUFFIX}${process.pid}-${randomBytes(TEMPORARY_ID_BYTES).toString('hex')}`;
  try {
    const descriptor = openSync(temporary, 'wx', FILE_MODE);
    try {
      writeSync(descriptor, JSON.stringify(value, null, 2));
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  const directoryDescriptor = openSync(directory, 'r');
  try {
    fsyncSync(directoryDescriptor);
  } finally {
    closeSync(directoryDescriptor);
  }
};

const deviceFields = ({ deviceArm, deviceSk }: OwnerFile): Pick<OwnerFile, 'deviceArm' | 'deviceSk'> =>
  deviceSk === undefined ? {} : { ...(deviceArm === undefined ? {} : { deviceArm }), deviceSk };

export type DirectoryStoreOptions = { readonly clock?: Clock };

// A store's directory is always an absolute path: nothing depends on the
// working directory.
const absoluteDirectory = (directory: string): string => {
  if (!isAbsolute(directory)) throw new Error(`a store's directory must be an absolute path, not ${JSON.stringify(directory)}`);
  return directory;
};

export const directoryOwnerStore = (directory: string, { clock = systemClock }: DirectoryStoreOptions = {}): OwnerStore => {
  absoluteDirectory(directory);
  const ownerFile = join(directory, OWNER_FILE);
  const rosterFile = join(directory, ROSTER_FILE);
  const readOwnerFile = (): OwnerFile | undefined => readJson<OwnerFile>(ownerFile);

  return {
    // The records without the device beside them; none until a deploy wrote an address.
    readOwner: () => {
      const file = readOwnerFile();
      if (file?.contractAddress === undefined) return undefined;
      const { deviceArm: _arm, deviceSk: _secret, ...record } = file;
      return record as OwnerRecord;
    },
    // The records replaced, the device beside them kept.
    writeOwner: (record) => replaceFile(directory, ownerFile, { ...record, ...deviceFields(readOwnerFile() ?? {}) }),
    ownerWrittenAt: () => (readOwnerFile()?.contractAddress === undefined ? undefined : statSync(ownerFile).mtime),
    // owner.json moves aside whole, its device with it, readable by its owner alone.
    setAsideOwner: () => {
      const keptAt = join(directory, `${SET_ASIDE_PREFIX}${clock().getTime()}.json`);
      renameSync(ownerFile, keptAt);
      chmodSync(keptAt, FILE_MODE);
      return keptAt;
    },
    readRoster: (): Roster => {
      const stored = readJson<Roster | readonly RosterEntry[]>(rosterFile);
      if (stored === undefined) return EMPTY_ROSTER;
      // The roster was a bare list of entries before it recorded owed rotations.
      return Array.isArray(stored) ? { entries: stored } : (stored as Roster);
    },
    writeRoster: (roster) => replaceFile(directory, rosterFile, roster),
  };
};

// The owner's device whose secret is kept in the directory's owner.json.
export type DirectoryDeviceKeys = {
  // The device kept there, if any.
  readonly read: () => OwnerDevice | undefined;
  // Keeps `device` there, before any record names it, and returns it. A
  // device already kept is never replaced: an account's key is not lost to a
  // second deploy.
  readonly keep: <D extends LocalOwnerDevice>(device: D) => D;
};

export class DeviceAlreadyKeptError extends Error {
  override readonly name = 'DeviceAlreadyKeptError';
}

export const directoryDeviceKeys = (directory: string): DirectoryDeviceKeys => {
  absoluteDirectory(directory);
  const ownerFile = join(directory, OWNER_FILE);
  return {
    read: () => {
      const file = readJson<OwnerFile>(ownerFile);
      return file?.deviceSk === undefined ? undefined : ownerDeviceFromSecret(file.deviceArm ?? 'v1', file.deviceSk);
    },
    keep: (device) => {
      const file = readJson<OwnerFile>(ownerFile) ?? {};
      if (file.deviceSk !== undefined) throw new DeviceAlreadyKeptError(`${ownerFile} already holds an owner device`);
      replaceFile(directory, ownerFile, { ...file, deviceArm: device.arm, deviceSk: device.secretText() });
      return device;
    },
  };
};
