// The owner's side of read-bearing grants (grants draft sections 5.1, 7, 8
// and 9.6), and the roster of read grants the owner keeps.
//
// Issuing:
// 1. finish what an interrupted run left;
// 2. validate the request: the grantee key (section 3.3), read_pk (8.1) and
//    the issue rules (5.1), before any transaction;
// 3. rotate before share (8.2), below;
// 4. issue under the owner device, and seal the view to the request's read_pk.
//
// Revoking one read grant, or all of them, is followed by the same rotation
// (8.6): the revoked delegate keeps what it read, and reads nothing after.
//
// The rotation marks every other live read grant for a re-seal, rotates
// `enc_key`, re-encrypts live holdings, then re-seals each marked grant to
// the key its record's `read_pk_hash` names (8.5). A live read grant the
// roster holds no key for is surfaced as requiring reconnection (8.2).
//
// The roster is written before each step it records, so a crash between steps
// leaves every blinded grant marked, never silently blinded, and every
// revocation still owing its rotation.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  type Bytes32,
  type GrantScope,
  fromHex,
  grantIdFor,
  hexOf,
  issueRuleRefusal,
  keyRefusal,
  readPkHash,
  readPkRefusal,
  sealView,
} from '../../src/index.ts';
import type { GrantRecord as LedgerGrantRecord, Ledger } from '../managed/Account/contract/index.js';
import { type GrantRequest, type GrantResponse, type ScopeJson, scopeFromJson, scopeToJson, writeGrantResponse } from './agent.ts';
import { timed } from './connect.ts';
import { stateFile } from './profile.ts';
import type { Session } from './session.ts';

const ROSTER = stateFile('roster.json');

// `issuing` is written before `issue_grant` is submitted and `issued` once it
// lands; `revoking` before a revocation is submitted and `revoked` once the
// rotation after it is done. `unlisted` is a live read grant found on chain
// that the roster held no key for, which the owner must reconnect.
type RosterStatus = 'issuing' | 'issued' | 'revoking' | 'revoked' | 'unlisted';

type RosterEntry = {
  readonly grantId: string;
  readonly status: RosterStatus;
  readonly slot?: number;
  readonly readPk?: string;
  readonly scope?: ScopeJson;
  // Marked before a rotation blinds the grant, cleared by its re-seal.
  readonly resealPending?: boolean;
  // Every re-seal is recorded (section 8 item 5).
  readonly reseals?: number;
};

// The scope the owner grants, less the salt and read_pk_hash issuance adds.
export type ScopeTerms = Omit<GrantScope, 'salt' | 'readPkHash'>;

// Live as a spend would find it (section 6.2 steps 2 and 3): active, current
// epoch and generation, and not past `expires_at` by the owner's clock.
const isLiveRecord = (state: Ledger, record: LedgerGrantRecord): boolean => {
  const isExpired = record.scope.expires_at !== 0n && BigInt(Math.floor(Date.now() / 1000)) >= record.scope.expires_at;
  return record.active && record.epoch === state.device_epoch && record.gen === state.grant_generation && !isExpired;
};

const liveRecord = (state: Ledger, grantId: string): LedgerGrantRecord | undefined => {
  const id = fromHex(grantId, 32);
  if (!state.grants.member(id)) return undefined;
  const record = state.grants.lookup(id);
  return isLiveRecord(state, record) ? record : undefined;
};

const isZero = (bytes: Uint8Array): boolean => bytes.every((byte) => byte === 0);

// The roster as stored. `rotationOwed` is written before a revocation is
// submitted and cleared once the rotation after it is done, so a revocation
// that lands while the script dies still gets its rotation, once, however
// many grants it revoked.
type RosterFile = { readonly entries: readonly RosterEntry[]; readonly rotationOwed?: string };

const readRosterFile = (): RosterFile => {
  if (!existsSync(ROSTER)) return { entries: [] };
  const stored: RosterFile | readonly RosterEntry[] = JSON.parse(readFileSync(ROSTER, 'utf8'));
  // The roster was a bare list of entries before it recorded owed rotations.
  return Array.isArray(stored) ? { entries: stored } : (stored as RosterFile);
};

const recordOf = (state: Ledger, grantId: string): LedgerGrantRecord | undefined => {
  const id = fromHex(grantId, 32);
  return state.grants.member(id) ? state.grants.lookup(id) : undefined;
};

const openRoster = (session: Session) => {
  let file = readRosterFile();
  const save = (next: RosterFile): void => {
    file = next;
    writeFileSync(ROSTER, JSON.stringify(file, null, 2), { mode: 0o600 });
  };
  const entries = (): readonly RosterEntry[] => file.entries;
  const update = (grantId: string, change: (entry: RosterEntry) => RosterEntry): void =>
    save({ ...file, entries: file.entries.map((entry) => (entry.grantId === grantId ? change(entry) : entry)) });
  const upsert = (entry: RosterEntry): void => save({ ...file, entries: [...file.entries.filter((listed) => listed.grantId !== entry.grantId), entry] });
  const oweRotation = (reason: string): void => save({ ...file, rotationOwed: reason });

  // Seals the current secret to a roster entry's read key, only if the record
  // on chain names that key.
  const sealTo = (entry: RosterEntry, record: LedgerGrantRecord): GrantResponse => {
    if (entry.readPk === undefined || entry.scope === undefined || entry.slot === undefined) throw new Error(`the roster holds no read key for ${entry.grantId}`);
    const readPk = fromHex(entry.readPk, 32);
    if (hexOf(readPkHash(readPk)) !== hexOf(record.scope.read_pk_hash)) {
      throw new Error(`invalid_request: the roster's read_pk for ${entry.grantId} is not the one its record names`);
    }
    const grantId = fromHex(entry.grantId, 32);
    const response = { grantId, slot: entry.slot, scope: scopeFromJson(entry.scope), view: sealView(readPk, grantId, session.self, session.encSecret()) };
    writeGrantResponse(response);
    return response;
  };

  const resealMarked = async (): Promise<void> => {
    const state = await session.readLedger();
    for (const entry of file.entries.filter((candidate) => candidate.resealPending === true)) {
      const record = liveRecord(state, entry.grantId);
      const isResealed = record !== undefined && entry.status === 'issued';
      if (isResealed) {
        sealTo(entry, record);
        console.log(`  re-sealed the current secret to the live read grant at slot ${entry.slot}`);
      }
      update(entry.grantId, (marked) => ({ ...marked, resealPending: false, reseals: (marked.reseals ?? 0) + (isResealed ? 1 : 0) }));
    }
  };

  // Rotates `enc_key` with every other live, issued read grant marked first.
  // A grant being revoked is never re-sealed.
  const rotateAndReseal = async (reason: string, exceptGrantId?: string): Promise<void> => {
    const before = await session.readLedger();
    const listed = new Map(file.entries.map((entry) => [entry.grantId, entry] as const));
    for (const [id, record] of before.grants) {
      const liveId = hexOf(id);
      if (liveId === exceptGrantId || !isLiveRecord(before, record) || isZero(record.scope.read_pk_hash)) continue;
      const entry = listed.get(liveId);
      if (entry === undefined) upsert({ grantId: liveId, status: 'unlisted' });
      else if (entry.status === 'issued') update(liveId, (issued) => ({ ...issued, resealPending: true }));
    }
    for (const entry of file.entries.filter((candidate) => candidate.status === 'unlisted')) {
      console.log(`  the live read grant ${entry.grantId} is not in the roster: it requires reconnection`);
    }
    const reencrypted = await timed(`${reason}: rotate_enc_key (${session.device.arm}) and re-encryption`, () => session.rotateEncKey());
    console.log(`  re-encrypted ${reencrypted} held coin(s) under the new enc_key`);
    await resealMarked();
  };

  // The rotation a revocation owes, once; every grant whose revocation has
  // landed is then revoked in the roster.
  const settleOwedRotation = async (): Promise<void> => {
    if (file.rotationOwed === undefined) return;
    await rotateAndReseal(file.rotationOwed);
    const state = await session.readLedger();
    for (const entry of file.entries.filter((candidate) => candidate.status === 'revoking')) {
      if (recordOf(state, entry.grantId)?.active !== true) update(entry.grantId, (revoking) => ({ ...revoking, status: 'revoked' }));
    }
    save({ entries: file.entries });
  };

  // What an interrupted run left: the view of a grant that landed, a
  // revocation that never landed (retried), the rotation a landed one owes,
  // and re-seals still marked.
  const finishInterrupted = async (): Promise<void> => {
    let state = await session.readLedger();
    for (const entry of file.entries.filter((candidate) => candidate.status === 'issuing')) {
      const record = liveRecord(state, entry.grantId);
      if (record === undefined) continue;
      sealTo(entry, record);
      update(entry.grantId, (issuing) => ({ ...issuing, status: 'issued' }));
      console.log(`  sealed the view of the grant at slot ${entry.slot}, which landed in an interrupted run`);
    }
    for (const entry of file.entries.filter((candidate) => candidate.status === 'revoking')) {
      if (recordOf(state, entry.grantId)?.active !== true) continue;
      oweRotation('rotate after a retried revocation');
      await timed(`retried revoke_grant (${session.device.arm})`, () => session.calls.revokeGrant(fromHex(entry.grantId, 32)));
      state = await session.readLedger();
    }
    if (file.entries.some((entry) => entry.status === 'revoking') && file.rotationOwed === undefined) oweRotation('rotation owed by an interrupted revocation');
    await settleOwedRotation();
    await resealMarked();
  };

  // The roster entry a revocation targets: by grant id, or by slot when the
  // slot names exactly one issued grant.
  const target = (grantIdOrSlot: string): RosterEntry => {
    const revocable = file.entries.filter((entry) => entry.status === 'issued' || entry.status === 'issuing' || entry.status === 'revoking');
    const byId = revocable.find((entry) => entry.grantId === grantIdOrSlot);
    if (byId !== undefined) return byId;
    const atSlot = revocable.filter((entry) => String(entry.slot) === grantIdOrSlot);
    if (atSlot.length === 1 && atSlot[0] !== undefined) return atSlot[0];
    if (atSlot.length > 1) throw new Error(`slot ${grantIdOrSlot} holds ${atSlot.length} grants: name one by id (${atSlot.map((entry) => entry.grantId).join(', ')})`);
    throw new Error(`the roster holds no revocable grant ${grantIdOrSlot}`);
  };

  return { entries, update, upsert, sealTo, rotateAndReseal, oweRotation, settleOwedRotation, finishInterrupted, target };
};

// Finishes what an interrupted run left, on its own: used before a step whose
// outcome must not be confounded by a rotation (scripts/inFlight.ts).
export const finishInterrupted = async (session: Session): Promise<void> => openRoster(session).finishInterrupted();

export const issueReadGrant = async (session: Session, request: GrantRequest, terms: ScopeTerms, salt: Bytes32): Promise<GrantResponse> => {
  const roster = openRoster(session);
  await roster.finishInterrupted();

  if (request.account !== session.address) throw new Error('the request names another account');
  if (!terms.read) throw new Error('a read grant must carry read');
  const keyProblem = keyRefusal(request.granteeKey);
  if (keyProblem !== undefined) throw new Error(`invalid_request: ${keyProblem}`);
  const readProblem = readPkRefusal(request.readPk);
  if (readProblem !== undefined) throw new Error(`invalid_request: ${readProblem}`);
  const scope: GrantScope = { ...terms, salt, readPkHash: readPkHash(request.readPk) };
  const ruleProblem = issueRuleRefusal(scope);
  if (ruleProblem !== undefined) throw new Error(`invalid_request: ${ruleProblem}`);
  const grantId = hexOf(grantIdFor(session.self, request.granteeKey, request.clientId, request.slot));

  await roster.rotateAndReseal('rotate before share', grantId);

  // A re-issue over a revoked id keeps that id's re-seal history.
  const previous = roster.entries().find((listed) => listed.grantId === grantId);
  const entry: RosterEntry = { grantId, status: 'issuing', slot: request.slot, readPk: hexOf(request.readPk), scope: scopeToJson(scope), reseals: previous?.reseals ?? 0 };
  roster.upsert(entry);
  await timed(`issue_grant (${session.device.arm})`, () => session.calls.issueGrant(fromHex(grantId, 32), scope));
  const record = liveRecord(await session.readLedger(), grantId);
  if (record === undefined) throw new Error('the issued grant is not live on chain');
  const response = roster.sealTo(entry, record);
  roster.update(grantId, (issuing) => ({ ...issuing, status: 'issued' }));
  return response;
};

// Section 7.1, then section 8 item 6. The grant is named by id, or by a slot
// that holds exactly one.
//
// `beforeRotation` runs once the revocation has landed and before the
// rotation, the window in which only the revocation separates the delegate
// from the account.
export const revokeReadGrant = async (session: Session, grantIdOrSlot: string, beforeRotation?: () => Promise<void>): Promise<Bytes32> => {
  const roster = openRoster(session);
  await roster.finishInterrupted();
  const entry = roster.target(grantIdOrSlot);
  roster.update(entry.grantId, (issued) => ({ ...issued, status: 'revoking' }));
  roster.oweRotation('rotate after revocation');
  const grantId = fromHex(entry.grantId, 32);
  await timed(`revoke_grant (${session.device.arm})`, () => session.calls.revokeGrant(grantId));
  await beforeRotation?.();
  await roster.settleOwedRotation();
  return grantId;
};

// Section 7.2, then section 8 item 6: no grant survives, so the rotation
// re-seals to none. The rotation is owed whatever the roster lists, since a
// delegate it doesn't list still holds the current secret.
export const revokeEveryGrant = async (session: Session): Promise<void> => {
  const roster = openRoster(session);
  await roster.finishInterrupted();
  for (const entry of roster.entries().filter((listed) => listed.status === 'issued' || listed.status === 'issuing')) {
    roster.update(entry.grantId, (issued) => ({ ...issued, status: 'revoking' }));
  }
  roster.oweRotation('rotate after revoke-all');
  await timed(`revoke_all_grants (${session.device.arm})`, () => session.calls.revokeAllGrants());
  await roster.settleOwedRotation();
};
