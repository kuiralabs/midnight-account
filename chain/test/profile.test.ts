// The repository's profile: the records directory a caller names with
// MIDNIGHT_ACCOUNT_STATE_DIR, and the owner store over it. The profile reads
// the environment when it loads, so this file names the directory first.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const records = mkdtempSync(join(tmpdir(), 'bench-profile-'));
process.env.MIDNIGHT_ACCOUNT_STATE_DIR = records;
delete process.env.BENCH_PROFILE;

const { OWNER_STORE, STATE_DIR } = await import('../app/profile.ts');

after(() => rmSync(records, { recursive: true, force: true }));

describe('the records directory', () => {
  it('is the one MIDNIGHT_ACCOUNT_STATE_DIR names', () => {
    assert.equal(fileURLToPath(STATE_DIR), `${records}/`);
  });

  it('holds the owner store, as owner.json', () => {
    const record = { contractAddress: 'ab'.repeat(32), deviceArm: 'k1' as const, deviceSk: 'cd'.repeat(32), bootSalt: '00'.repeat(32), encryptionSecret: '01'.repeat(32) };
    OWNER_STORE.writeOwner(record);
    assert.deepEqual(JSON.parse(readFileSync(join(records, 'owner.json'), 'utf8')), record);
  });
});
