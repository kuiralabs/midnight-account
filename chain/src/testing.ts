// The test suites every implementation of the SDK's stores must pass. An
// application runs them against its own store, in its own tests, so a
// store that loses or mixes what the SDK gave it is found there, not on
// chain.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AgentStore } from './agent.ts';
import type { OwnerRecord, OwnerStore, Roster } from './ownerStore.ts';

const RECORD: OwnerRecord = {
  contractAddress: 'ab'.repeat(32),
  bootSalt: 'ef'.repeat(32),
  encryptionSecret: '12'.repeat(32),
  pendingEncryptionSecrets: ['34'.repeat(32)],
  retiredEncryptionSecrets: ['56'.repeat(32)],
  pendingChanges: [{ nonce: '78'.repeat(32), color: '00'.repeat(32), value: '250000' }],
};

const ROSTER: Roster = {
  entries: [
    { grantId: 'aa'.repeat(32), status: 'issued', slot: 1, readPk: 'bb'.repeat(32), reseals: 2 },
    { grantId: 'cc'.repeat(32), status: 'revoking', slot: 2, issuingSince: 1_790_000_000, issuingFromNonce: '7' },
  ],
  rotationOwed: 'rotate after revocation',
};

// `fresh` makes an empty store each time it is called.
export const ownerStoreConformance = (name: string, fresh: () => OwnerStore): void => {
  describe(`${name}, as an owner store`, () => {
    it('is empty before anything is written', () => {
      const store = fresh();
      assert.equal(store.readOwner(), undefined);
      assert.equal(store.ownerWrittenAt(), undefined);
      assert.deepEqual(store.readRoster(), { entries: [] });
    });

    it('reads back the records it was given', () => {
      const store = fresh();
      store.writeOwner(RECORD);
      assert.deepEqual(store.readOwner(), RECORD);
    });

    it('replaces the records whole', () => {
      const store = fresh();
      store.writeOwner(RECORD);
      const { pendingEncryptionSecrets: _dropped, ...rest } = RECORD;
      store.writeOwner(rest);
      assert.deepEqual(store.readOwner(), rest);
    });

    it('says when the records were last written', () => {
      const store = fresh();
      const before = Date.now();
      store.writeOwner(RECORD);
      const writtenAt = store.ownerWrittenAt();
      assert.ok(writtenAt !== undefined && writtenAt.getTime() >= before - 1000 && writtenAt.getTime() <= Date.now() + 1000);
    });

    it('reads back the roster it was given, a rotation owed included, and replaces it whole', () => {
      const store = fresh();
      store.writeRoster(ROSTER);
      assert.deepEqual(store.readRoster(), ROSTER);
      store.writeRoster({ entries: ROSTER.entries });
      assert.deepEqual(store.readRoster(), { entries: ROSTER.entries });
    });

    it('keeps the records and the roster apart', () => {
      const store = fresh();
      store.writeOwner(RECORD);
      store.writeRoster(ROSTER);
      store.writeOwner({ ...RECORD, encryptionSecret: '9a'.repeat(32) });
      assert.deepEqual(store.readRoster(), ROSTER);
    });

    it('sets aside the records of a deploy that never landed, and then reads as empty', () => {
      const store = fresh();
      store.writeOwner(RECORD);
      const keptAt = store.setAsideOwner();
      assert.ok(keptAt.length > 0);
      assert.equal(store.readOwner(), undefined);
      assert.equal(store.ownerWrittenAt(), undefined);
    });
  });
};

const INCARNATION = `${'cd'.repeat(32)}@7`;
const OTHER_INCARNATION = `${'cd'.repeat(32)}@9`;

// `fresh` makes an empty store each time it is called.
export const agentStoreConformance = (name: string, fresh: () => AgentStore): void => {
  describe(`${name}, as an agent store`, () => {
    it('starts an incarnation it has never seen from nothing', () => {
      assert.deepEqual(fresh().runningSpend(INCARNATION), { spent: 0n, pending: [] });
    });

    it('reads back the running spend and the pending spends it was given', () => {
      const store = fresh();
      store.keepRunningSpend(INCARNATION, { spent: 300_000n, pending: [100_000n, 50_000n] });
      assert.deepEqual(store.runningSpend(INCARNATION), { spent: 300_000n, pending: [100_000n, 50_000n] });
    });

    it('replaces an incarnation\'s figure whole', () => {
      const store = fresh();
      store.keepRunningSpend(INCARNATION, { spent: 300_000n, pending: [100_000n] });
      store.keepRunningSpend(INCARNATION, { spent: 400_000n, pending: [] });
      assert.deepEqual(store.runningSpend(INCARNATION), { spent: 400_000n, pending: [] });
    });

    it('keeps one incarnation apart from another, so a grant issued again starts from nothing', () => {
      const store = fresh();
      store.keepRunningSpend(INCARNATION, { spent: 500_000n, pending: [] });
      assert.deepEqual(store.runningSpend(OTHER_INCARNATION), { spent: 0n, pending: [] });
      store.keepRunningSpend(OTHER_INCARNATION, { spent: 1n, pending: [2n] });
      assert.deepEqual(store.runningSpend(INCARNATION), { spent: 500_000n, pending: [] });
    });

    it('holds no response that never came off chain', () => {
      assert.equal(fresh().response(new Uint8Array(32).fill(0xab)), undefined);
    });
  });
};
