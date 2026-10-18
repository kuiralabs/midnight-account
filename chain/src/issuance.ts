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
  type GrantRequest,
  type ScopeJson,
  scopeFromJson,
  scopeToJson,
  issueRuleRefusal,
  keyRefusal,
  readPkHash,
  readPkRefusal,
  sealMailbox,
} from '@kuiralabs/midnight-account';
import type { GrantRecord as LedgerGrantRecord, Ledger } from '../managed/Account/contract/index.js';
import { type IssuedResponse, writeGrantResponse } from './agent.ts';
import { timed } from './connect.ts';
import { appendToMailbox } from './mailbox.ts';
import { accountReader, opensSpentCommit } from './reader.ts';
import { stateFile } from './profile.ts';
import type { Session } from './session.ts';

const ROSTER = stateFile('roster.json');

// `issuing` is written before `issue_grant` is submitted and `issued` once it
// lands, or `abandoned` once it can no longer land; `revoking` before a
// revocation is submitted and `revoked` once the rotation after it is done.
// `unlisted` is a live read grant found on chain that the roster held no key
// for, which the owner must reconnect.
type RosterStatus = 'issuing' | 'issued' | 'abandoned' | 'revoking' | 'revoked' | 'unlisted';

export type RosterEntry = {
  readonly grantId: string;
  readonly status: RosterStatus;
  readonly slot?: number;
  readonly readPk?: string;
  readonly scope?: ScopeJson;
  // Marked before a rotation blinds the grant, cleared by its re-seal.
  readonly resealPending?: boolean;
  // Every re-seal is recorded (section 8 item 5).
  readonly reseals?: number;
  // When `issue_grant` was started: in seconds by the wall clock its expiry
  // is set by, and the account's auth_nonce then, which the record it lands
  // as carries as `issued_at` or more.
  readonly issuingSince?: number;
  readonly issuingFromNonce?: string;
};

// midnight-js builds every contract call to expire an hour after it is built
// (`ttlOneHour`), and the node refuses it after that, by block time. The
// margin covers the moments between recording `issuing` and building the
// call, and a block clock trailing the wall clock.
const CALL_TTL_SECONDS = 60 * 60;
const TTL_MARGIN_SECONDS = 5 * 60;
export const ISSUE_WINDOW_SECONDS = CALL_TTL_SECONDS + TTL_MARGIN_SECONDS;

// Whether an `issue_grant` started at `issuingSince` could still land at
// block time `now`, both in seconds.
export const issueCouldStillLand = (issuingSince: number, now: number): boolean => now <= issuingSince + ISSUE_WINDOW_SECONDS;

const wallClockSeconds = (): number => Math.floor(Date.now() / 1000);

// The scope the owner grants, less the salt and read_pk_hash issuance adds.
export type ScopeTerms = Omit<GrantScope, 'salt' | 'readPkHash'>;

// The limits an owner sets on an agent's request; the operation and the
// pinned payee come from the request.
export type GrantLimits = {
  readonly color: Bytes32;
  readonly perCallCap: bigint;
  readonly cap: bigint;
  readonly maxCoinValue: bigint;
  readonly expiresInSeconds: number;
};

const NIGHT: Bytes32 = new Uint8Array(32);
const DAY_SECONDS = 24 * 60 * 60;
// Section 4.2's recipient kind for a contract address; the other payee a
// request can name is a shielded coin public key.
const CONTRACT_ADDRESS = 3;

export const DEFAULT_LIMITS: GrantLimits = { color: NIGHT, perCallCap: 300_000n, cap: 500_000n, maxCoinValue: 2_000_000n, expiresInSeconds: DAY_SECONDS };

// A read-bearing shielded spend to the payee the request names, pinned as the
// grant's recipient, or to any shielded coin key when it names none (kind 0).
// `expires_at` is in seconds since the Unix epoch, as the block time Compact
// compares it to.
export const termsFor = (request: GrantRequest, limits: GrantLimits, now: Date = new Date()): ScopeTerms => ({
  withdrawUnshielded: false,
  withdrawShielded: request.payToKind !== CONTRACT_ADDRESS,
  withdrawShieldedToContract: request.payToKind === CONTRACT_ADDRESS,
  read: true,
  object: { color: limits.color, recipientKind: request.payToKind, recipient: request.payTo, maxCoinValue: limits.maxCoinValue },
  perCallCap: limits.perCallCap,
  cap: limits.cap,
  expiresAt: BigInt(Math.floor(now.getTime() / 1000) + limits.expiresInSeconds),
  rpIdHash: new Uint8Array(32),
  windowLen: 0n,
  windowCap: 0n,
});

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
  // on chain names that key: into the account's inbox, the grant mailbox the
  // grantee reads from chain, and into the response file, the fallback a QR
  // code or link would carry.
  const sealTo = async (entry: RosterEntry, record: LedgerGrantRecord): Promise<IssuedResponse> => {
    if (entry.readPk === undefined || entry.scope === undefined || entry.slot === undefined) throw new Error(`the roster holds no read key for ${entry.grantId}`);
    const readPk = fromHex(entry.readPk, 32);
    if (hexOf(readPkHash(readPk)) !== hexOf(record.scope.read_pk_hash)) {
      throw new Error(`invalid_request: the roster's read_pk for ${entry.grantId} is not the one its record names`);
    }
    const grantId = fromHex(entry.grantId, 32);
    const scope = scopeFromJson(entry.scope);
    // One sealed message, two transports: the fallback file first, then the
    // mailbox on chain.
    const parts = sealMailbox(readPk, grantId, session.self, { salt: scope.salt, object: scope.object, rpIdHash: scope.rpIdHash, encSecret: session.encSecret() });
    const response: IssuedResponse = { grantId, slot: entry.slot, parts };
    writeGrantResponse(response);
    await timed(`grant mailbox: append_inbox x${parts.length} (${session.device.arm})`, () => appendToMailbox(session.calls.appendInbox, parts));
    return response;
  };

  // Every marked grant is re-sealed; one that fails stays marked for the
  // next run, which retries it without rotating again, and the others go on.
  const resealMarked = async (): Promise<void> => {
    const state = await session.readLedger();
    const failures: string[] = [];
    for (const entry of file.entries.filter((candidate) => candidate.resealPending === true)) {
      const record = liveRecord(state, entry.grantId);
      const isResealed = record !== undefined && entry.status === 'issued';
      if (isResealed) {
        try {
          await sealTo(entry, record);
        } catch (error) {
          failures.push(`${entry.grantId}: ${error instanceof Error ? error.message : String(error)}`);
          continue;
        }
        console.log(`  re-sealed the current secret to the live read grant at slot ${entry.slot}`);
      }
      update(entry.grantId, (marked) => ({ ...marked, resealPending: false, reseals: (marked.reseals ?? 0) + (isResealed ? 1 : 0) }));
    }
    if (failures.length > 0) throw new Error(`re-seals left marked for the next run:\n${failures.join('\n')}`);
  };

  // Rotates `enc_key` with every other live, issued read grant marked for a
  // re-seal first. A grant being revoked is never marked.
  const markAndRotate = async (reason: string, exceptGrantId?: string): Promise<void> => {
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
  };

  const rotateAndReseal = async (reason: string, exceptGrantId?: string): Promise<void> => {
    await markAndRotate(reason, exceptGrantId);
    await resealMarked();
  };

  // The rotation a revocation owes, once; every grant whose revocation has
  // landed is then revoked in the roster.
  const settleOwedRotation = async (): Promise<void> => {
    if (file.rotationOwed === undefined) return;
    await markAndRotate(file.rotationOwed);
    // The rotation is done: clear the debt before the re-seals, which stay
    // marked and retry on their own if any fails.
    const state = await session.readLedger();
    for (const entry of file.entries.filter((candidate) => candidate.status === 'revoking')) {
      if (recordOf(state, entry.grantId)?.active !== true) update(entry.grantId, (revoking) => ({ ...revoking, status: 'revoked' }));
    }
    save({ entries: file.entries });
    await resealMarked();
  };

  // What an interrupted run left: the view of a grant that landed, a
  // revocation that never landed (retried), the rotation a landed one owes,
  // and re-seals still marked.
  // An interrupted issue that landed is sealed, or, if its grant is no
  // longer live, recorded as issued with nothing left to seal. One with
  // nothing on chain from it (no record, or only an older tombstone) waits
  // until its call can no longer land, then is abandoned. One recorded before
  // start times were kept starts its clock now, later than its call was built.
  const settleInterruptedIssues = async (state: Ledger): Promise<void> => {
    const issuing = file.entries.filter((candidate) => candidate.status === 'issuing');
    if (issuing.length === 0) return;
    const now = Math.floor((await accountReader(session.address).readBlockTime()).getTime() / 1000);
    for (const entry of issuing) {
      const live = liveRecord(state, entry.grantId);
      const record = recordOf(state, entry.grantId);
      const landed = record !== undefined && (entry.issuingFromNonce === undefined || record.issued_at >= BigInt(entry.issuingFromNonce));
      if (live !== undefined) {
        await sealTo(entry, live);
        update(entry.grantId, (sealed) => ({ ...sealed, status: 'issued' }));
        console.log(`  sealed the view of the grant at slot ${entry.slot}, which landed in an interrupted run`);
      } else if (landed) {
        update(entry.grantId, (lapsed) => ({ ...lapsed, status: 'issued' }));
        console.log(`  the grant at slot ${entry.slot} landed in an interrupted run and is no longer live: nothing to seal`);
      } else if (entry.issuingSince === undefined) {
        update(entry.grantId, (unstamped) => ({ ...unstamped, issuingSince: wallClockSeconds() }));
      } else if (!issueCouldStillLand(entry.issuingSince, now)) {
        update(entry.grantId, (lost) => ({ ...lost, status: 'abandoned' }));
        console.log(`  abandoned the grant at slot ${entry.slot}: its interrupted issue never landed, and no longer can`);
      }
    }
  };

  const finishInterrupted = async (): Promise<void> => {
    let state = await session.readLedger();
    await settleInterruptedIssues(state);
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

  return { entries, update, upsert, sealTo, rotateAndReseal, oweRotation, settleOwedRotation, finishInterrupted };
};

// What a revocation names: one revocable grant, by grant id or by a slot that
// holds exactly one; or, when the id or slot names only grants the roster
// already holds as revoked, those. A revocation an interrupted run left owing
// its rotation is finished before the target is looked for, so naming that
// grant again finds it revoked, and says so. A grant the roster holds as
// revoked but the chain holds as active (issued again under its id from
// another copy of the roster) is revocable: the chain is what spends.
export type RevocationTarget = { readonly entry: RosterEntry } | { readonly alreadyRevoked: readonly string[] };

export const revocationTarget = (entries: readonly RosterEntry[], grantIdOrSlot: string, isActiveOnChain: (grantId: string) => boolean): RevocationTarget => {
  const named = entries.filter((entry) => entry.grantId === grantIdOrSlot || String(entry.slot) === grantIdOrSlot);
  const revocable = named.filter(
    (entry) => entry.status === 'issued' || entry.status === 'issuing' || entry.status === 'revoking' || (entry.status === 'revoked' && isActiveOnChain(entry.grantId)),
  );
  const byId = revocable.find((entry) => entry.grantId === grantIdOrSlot);
  if (byId !== undefined) return { entry: byId };
  if (revocable.length === 1 && revocable[0] !== undefined) return { entry: revocable[0] };
  if (revocable.length > 1) throw new Error(`slot ${grantIdOrSlot} holds ${revocable.length} grants: name one by id (${revocable.map((entry) => entry.grantId).join(', ')})`);
  const revoked = named.filter((entry) => entry.status === 'revoked').map((entry) => entry.grantId);
  if (revoked.length > 0) return { alreadyRevoked: revoked };
  throw new Error(`the roster holds no revocable grant ${grantIdOrSlot}`);
};

// What a revocation did: the grants it revoked, and those it was named for
// that were revoked already.
export type Revocation = { readonly revoked: readonly Bytes32[]; readonly alreadyRevoked: readonly string[] };

// The roster as the owner last wrote it, for listing.
export const listRoster = (): readonly RosterEntry[] => readRosterFile().entries;

// Finishes what an interrupted run left, on its own: used before a step whose
// outcome must not be confounded by a rotation (scripts/inFlight.ts).
export const finishInterrupted = async (session: Session): Promise<void> => openRoster(session).finishInterrupted();

export const issueReadGrant = async (session: Session, request: GrantRequest, terms: ScopeTerms, salt: Bytes32): Promise<IssuedResponse> => {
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
  const { auth_nonce: authNonce } = await session.readLedger();
  const entry: RosterEntry = {
    grantId,
    status: 'issuing',
    slot: request.slot,
    readPk: hexOf(request.readPk),
    scope: scopeToJson(scope),
    reseals: previous?.reseals ?? 0,
    issuingSince: wallClockSeconds(),
    issuingFromNonce: authNonce.toString(),
  };
  roster.upsert(entry);
  await timed(`issue_grant (${session.device.arm})`, () => session.calls.issueGrant(fromHex(grantId, 32), scope));
  const record = liveRecord(await session.readLedger(), grantId);
  if (record === undefined) throw new Error('the issued grant is not live on chain');
  const response = await roster.sealTo(entry, record);
  roster.update(grantId, (issuing) => ({ ...issuing, status: 'issued' }));
  return response;
};

// Section 7.1, then section 8 item 6, for one grant or several: every grant
// is revoked first, then one rotation follows, so revoking many costs one
// rotation, not one each. A grant is named by id, or by a slot that holds
// exactly one.
//
// `beforeRotation` runs once the revocations have landed and before the
// rotation, the window in which only a revocation separates a delegate from
// the account.
export const revokeReadGrants = async (session: Session, grantIdsOrSlots: readonly string[], beforeRotation?: () => Promise<void>): Promise<Revocation> => {
  const roster = openRoster(session);
  await roster.finishInterrupted();
  const state = await session.readLedger();
  const targets = grantIdsOrSlots.map((target) => revocationTarget(roster.entries(), target, (grantId) => recordOf(state, grantId)?.active === true));
  const entries = [...new Map(targets.flatMap((target) => ('entry' in target ? [[target.entry.grantId, target.entry] as const] : []))).values()];
  const alreadyRevoked = [...new Set(targets.flatMap((target) => ('alreadyRevoked' in target ? target.alreadyRevoked : [])))];
  if (entries.length === 0) return { revoked: [], alreadyRevoked };
  for (const entry of entries) roster.update(entry.grantId, (issued) => ({ ...issued, status: 'revoking' }));
  roster.oweRotation(entries.length === 1 ? 'rotate after revocation' : `rotate after ${entries.length} revocations`);
  const grantIds = entries.map((entry) => fromHex(entry.grantId, 32));
  for (const grantId of grantIds) await timed(`revoke_grant (${session.device.arm})`, () => session.calls.revokeGrant(grantId));
  await beforeRotation?.();
  await roster.settleOwedRotation();
  return { revoked: grantIds, alreadyRevoked };
};

export const revokeReadGrant = (session: Session, grantIdOrSlot: string, beforeRotation?: () => Promise<void>): Promise<Revocation> =>
  revokeReadGrants(session, [grantIdOrSlot], beforeRotation);

// Whether a grant may spend at all: a read-only grant (no spend operation, or
// a cap of 0) is spent to its cap from the start, and is still worth keeping.
const canSpend = ({ scope }: LedgerGrantRecord): boolean =>
  (scope.op_withdraw_unshielded || scope.op_withdraw_shielded || scope.op_withdraw_shielded_to_contract) && scope.cap > 0n;

// The live read grants in `state` that may spend and are spent to their cap:
// they can never pay again, yet every rotation still re-seals to them. The
// owner holds each grant's salt in the roster, so whether the record's spent
// commitment opens at the cap is exact, not a guess.
export const exhaustedGrants = (state: Ledger): readonly RosterEntry[] =>
  listRoster().filter((entry) => {
    if (entry.status !== 'issued' || entry.scope === undefined) return false;
    const record = liveRecord(state, entry.grantId);
    return record !== undefined && canSpend(record) && opensSpentCommit(scopeFromJson(entry.scope), record.spent_commit, record.scope.cap);
  });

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
