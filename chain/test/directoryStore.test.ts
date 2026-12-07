// The SDK's owner store over a directory: the layout every account so far
// was made with, owner.json and roster.json, so the records of accounts
// made by earlier versions of mn open unchanged.

import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { K256Device, freshOwnerDevice } from '../src/device.ts';
import { DeviceAlreadyKeptError, directoryDeviceKeys, directoryOwnerStore } from '../src/directoryStore.ts';
import { ownerStoreConformance } from '../src/testing.ts';

const made: string[] = [];
after(() => {
  for (const directory of made) rmSync(directory, { recursive: true, force: true });
});
const freshDirectory = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'owner-store-'));
  made.push(directory);
  return directory;
};

ownerStoreConformance('the directory store', () => directoryOwnerStore(freshDirectory()));

// As an account deployed by mn 0.6.0-rc.10 left its records: the account's
// records and its device's secret, in one file.
const RC10_RECORDS = {
  contractAddress: '5e'.repeat(32),
  bootSalt: '3a'.repeat(32),
  encryptionSecret: '2b'.repeat(32),
  retiredEncryptionSecrets: ['1c'.repeat(32)],
};
const RC10_DEVICE_SECRET = '4f'.repeat(32);
const RC10_OWNER = { ...RC10_RECORDS, deviceArm: 'k1', deviceSk: RC10_DEVICE_SECRET };

describe('the directory store, over the records accounts were made with', () => {
  it('reads owner.json and roster.json as they were written, the device apart from the records', () => {
    const directory = freshDirectory();
    writeFileSync(join(directory, 'owner.json'), JSON.stringify(RC10_OWNER, null, 2));
    writeFileSync(join(directory, 'roster.json'), JSON.stringify({ entries: [{ grantId: 'aa'.repeat(32), status: 'issued', slot: 0 }] }, null, 2));
    const store = directoryOwnerStore(directory);
    assert.deepEqual(store.readOwner(), RC10_RECORDS);
    assert.deepEqual(store.readRoster(), { entries: [{ grantId: 'aa'.repeat(32), status: 'issued', slot: 0 }] });
    const device = directoryDeviceKeys(directory).read();
    assert.ok(device instanceof K256Device);
    assert.equal(device.secretText(), RC10_DEVICE_SECRET);
  });

  it('keeps the device when the records are rewritten, so the file stays readable by every release', () => {
    const directory = freshDirectory();
    writeFileSync(join(directory, 'owner.json'), JSON.stringify(RC10_OWNER));
    const store = directoryOwnerStore(directory);
    store.writeOwner({ ...RC10_RECORDS, encryptionSecret: '6d'.repeat(32) });
    assert.deepEqual(JSON.parse(readFileSync(join(directory, 'owner.json'), 'utf8')), { ...RC10_OWNER, encryptionSecret: '6d'.repeat(32) });
  });

  it('reads a roster written as a bare list, before it recorded owed rotations', () => {
    const directory = freshDirectory();
    writeFileSync(join(directory, 'roster.json'), JSON.stringify([{ grantId: 'bb'.repeat(32), status: 'revoked' }]));
    assert.deepEqual(directoryOwnerStore(directory).readRoster(), { entries: [{ grantId: 'bb'.repeat(32), status: 'revoked' }] });
  });

  it('writes the same files, readable by the owner alone, and leaves nothing half written', () => {
    const directory = freshDirectory();
    const store = directoryOwnerStore(directory);
    store.writeOwner(RC10_RECORDS);
    store.writeRoster({ entries: [] });
    assert.deepEqual(readdirSync(directory).sort(), ['owner.json', 'roster.json']);
    assert.deepEqual(JSON.parse(readFileSync(join(directory, 'owner.json'), 'utf8')), RC10_RECORDS);
    assert.equal(statSync(join(directory, 'owner.json')).mode & 0o777, 0o600);
    assert.equal(statSync(join(directory, 'roster.json')).mode & 0o777, 0o600);
  });

  it('sets aside owner.json beside it whole, under the time it was set aside, readable by the owner alone', () => {
    const directory = freshDirectory();
    const store = directoryOwnerStore(directory, { clock: () => new Date(1_790_000_000_123) });
    writeFileSync(join(directory, 'owner.json'), JSON.stringify(RC10_OWNER), { mode: 0o644 });
    const keptAt = store.setAsideOwner();
    assert.equal(keptAt, join(directory, 'owner.unlanded-1790000000123.json'));
    assert.deepEqual(JSON.parse(readFileSync(keptAt, 'utf8')), RC10_OWNER);
    assert.equal(statSync(keptAt).mode & 0o777, 0o600);
    assert.equal(directoryDeviceKeys(directory).read(), undefined);
  });

  it('leaves nothing beside a file when a write fails', () => {
    const directory = freshDirectory();
    const store = directoryOwnerStore(directory);
    store.writeOwner(RC10_RECORDS);
    chmodSync(directory, 0o500);
    try {
      assert.throws(() => store.writeOwner({ ...RC10_RECORDS, bootSalt: '00'.repeat(32) }));
    } finally {
      chmodSync(directory, 0o700);
    }
    assert.deepEqual(readdirSync(directory), ['owner.json']);
    assert.deepEqual(store.readOwner(), RC10_RECORDS);
  });

  it('is refused at a relative directory, which would depend on the working directory', () => {
    assert.throws(() => directoryOwnerStore('records'), /must be an absolute path/);
    assert.throws(() => directoryDeviceKeys('records'), /must be an absolute path/);
  });

  it('creates its directory on first write', () => {
    const directory = join(freshDirectory(), 'records', 'undeployed');
    directoryOwnerStore(directory).writeRoster({ entries: [] });
    assert.ok(statSync(directory).isDirectory());
  });
});

describe("the directory's device keys", () => {
  it('hold no device in a new directory', () => {
    assert.equal(directoryDeviceKeys(freshDirectory()).read(), undefined);
  });

  it('keep a device before any record names it, and read it back', () => {
    const directory = freshDirectory();
    const keys = directoryDeviceKeys(directory);
    const device = keys.keep(freshOwnerDevice('k1'));
    assert.equal(directoryOwnerStore(directory).readOwner(), undefined);
    assert.deepEqual(keys.read()?.pk, device.pk);
    assert.equal(statSync(join(directory, 'owner.json')).mode & 0o777, 0o600);
  });

  it('keep the device when the records are first written', () => {
    const directory = freshDirectory();
    const device = directoryDeviceKeys(directory).keep(freshOwnerDevice('v1'));
    directoryOwnerStore(directory).writeOwner(RC10_RECORDS);
    assert.deepEqual(directoryOwnerStore(directory).readOwner(), RC10_RECORDS);
    assert.deepEqual(directoryDeviceKeys(directory).read()?.pk, device.pk);
  });

  it('never replace a device already kept', () => {
    const directory = freshDirectory();
    writeFileSync(join(directory, 'owner.json'), JSON.stringify(RC10_OWNER));
    assert.throws(() => directoryDeviceKeys(directory).keep(freshOwnerDevice('k1')), DeviceAlreadyKeptError);
    assert.equal(JSON.parse(readFileSync(join(directory, 'owner.json'), 'utf8')).deviceSk, RC10_DEVICE_SECRET);
  });
});
