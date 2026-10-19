// The SDK's owner store over a directory: the layout every account so far
// was made with, owner.json and roster.json, so the records of accounts
// made by mn and by the bench open unchanged.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { directoryOwnerStore } from '../src/directoryStore.ts';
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

// As an account deployed by mn 0.6.0-rc.10 left its records.
const RC10_OWNER = {
  contractAddress: '5e'.repeat(32),
  deviceArm: 'k1',
  deviceSk: '4f'.repeat(32),
  bootSalt: '3a'.repeat(32),
  encryptionSecret: '2b'.repeat(32),
  retiredEncryptionSecrets: ['1c'.repeat(32)],
};

describe('the directory store, over the records accounts were made with', () => {
  it('reads owner.json and roster.json as they were written', () => {
    const directory = freshDirectory();
    writeFileSync(join(directory, 'owner.json'), JSON.stringify(RC10_OWNER, null, 2));
    writeFileSync(join(directory, 'roster.json'), JSON.stringify({ entries: [{ grantId: 'aa'.repeat(32), status: 'issued', slot: 0 }] }, null, 2));
    const store = directoryOwnerStore(directory);
    assert.deepEqual(store.readOwner(), RC10_OWNER);
    assert.deepEqual(store.readRoster(), { entries: [{ grantId: 'aa'.repeat(32), status: 'issued', slot: 0 }] });
  });

  it('reads a roster written as a bare list, before it recorded owed rotations', () => {
    const directory = freshDirectory();
    writeFileSync(join(directory, 'roster.json'), JSON.stringify([{ grantId: 'bb'.repeat(32), status: 'revoked' }]));
    assert.deepEqual(directoryOwnerStore(directory).readRoster(), { entries: [{ grantId: 'bb'.repeat(32), status: 'revoked' }] });
  });

  it('writes the same files, readable by the owner alone, and leaves nothing half written', () => {
    const directory = freshDirectory();
    const store = directoryOwnerStore(directory);
    store.writeOwner(RC10_OWNER as Parameters<typeof store.writeOwner>[0]);
    store.writeRoster({ entries: [] });
    assert.deepEqual(readdirSync(directory).sort(), ['owner.json', 'roster.json']);
    assert.deepEqual(JSON.parse(readFileSync(join(directory, 'owner.json'), 'utf8')), RC10_OWNER);
    assert.equal(statSync(join(directory, 'owner.json')).mode & 0o777, 0o600);
    assert.equal(statSync(join(directory, 'roster.json')).mode & 0o777, 0o600);
  });

  it('sets aside owner.json beside it, under the time it was set aside', () => {
    const directory = freshDirectory();
    const store = directoryOwnerStore(directory, { clock: () => new Date(1_790_000_000_123) });
    writeFileSync(join(directory, 'owner.json'), JSON.stringify(RC10_OWNER));
    const keptAt = store.setAsideOwner();
    assert.equal(keptAt, join(directory, 'owner.unlanded-1790000000123.json'));
    assert.deepEqual(JSON.parse(readFileSync(keptAt, 'utf8')), RC10_OWNER);
  });

  it('creates its directory on first write', () => {
    const directory = join(freshDirectory(), 'records', 'undeployed');
    directoryOwnerStore(directory).writeRoster({ entries: [] });
    assert.ok(statSync(directory).isDirectory());
  });
});
