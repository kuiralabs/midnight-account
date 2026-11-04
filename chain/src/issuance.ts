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
// The roster is written, through the owner store, before each step it
// records, so a crash between steps leaves every blinded grant marked, never
// silently blinded, and every revocation still owing its rotation.

import {
  type Bytes32,
  type DeviceKey,
  type GrantScope,
  type ReadKeyAttestation,
  fromHex,
  grantIdFor,
  hexOf,
  type GrantRequest,
  scopeFromJson,
  scopeToJson,
  issueRuleRefusal,
  keyRefusal,
  readPkHash,
  readPkRefusal,
  sealMailbox,
  grantViewsFrom,
  currentSecretFrom,
  deviceReadKeysFrom,
  sealOwnerDevice,
  sealOwnerGrant,
  sealOwnerSecret,
  verifyReadKeyAttestation,
  x25519PublicOf,
} from '@kuiralabs/midnight-account';
import type { GrantRecord as LedgerGrantRecord, Ledger } from '../managed/Account/contract/index.js';
import { DeviceNotOnAccountError, type OwnerDevice, deviceKeyOf, isLiveDevice, liveDeviceEntry } from './device.ts';
import type { Connection } from './connect.ts';
import type { Clock } from './context.ts';
import { type IssuedResponse, appendEntries, inboxEntries } from './mailbox.ts';
import type { OwnerRecord, OwnerStore, Roster, RosterEntry } from './ownerStore.ts';
import { timedStep } from './progress.ts';
import { ACCOUNT_BUILD_NAME, supportsCallerPin } from './build.ts';
import { CallerPinUnsupportedError } from './errors.ts';
import { accountReader, opensSpentCommit } from './reader.ts';
import { type Session, attestationHex, openSessionOver } from './session.ts';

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

const secondsOf = (clock: Clock): number => Math.floor(clock().getTime() / 1000);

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

// Section 4.2's recipient kind for a contract address; the other payee a
// request can name is a shielded coin public key.
const CONTRACT_ADDRESS = 3;

// A read-bearing shielded spend to the payee the request names, pinned as the
// grant's recipient, or to any shielded coin key when it names none (kind 0),
// and through the one calling contract the request names, if it names one.
// `expires_at` is in seconds since the Unix epoch, as the block time Compact
// compares it to.
export const termsFor = (request: GrantRequest, limits: GrantLimits, now: Date): ScopeTerms => ({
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
  ...(request.caller === undefined ? {} : { caller: request.caller }),
});

// Live as a spend would find it (section 6.2 steps 2 and 3): active, current
// epoch and generation, and not past `expires_at` at `now`, the owner's clock.
const isLiveRecord = (state: Ledger, record: LedgerGrantRecord, now: Date): boolean => {
  const isExpired = record.scope.expires_at !== 0n && BigInt(Math.floor(now.getTime() / 1000)) >= record.scope.expires_at;
  return record.active && record.epoch === state.device_epoch && record.gen === state.grant_generation && !isExpired;
};

const liveRecord = (state: Ledger, grantId: string, now: Date): LedgerGrantRecord | undefined => {
  const id = fromHex(grantId, 32);
  if (!state.grants.member(id)) return undefined;
  const record = state.grants.lookup(id);
  return isLiveRecord(state, record, now) ? record : undefined;
};

const isZero = (bytes: Uint8Array): boolean => bytes.every((byte) => byte === 0);

const recordOf = (state: Ledger, grantId: string): LedgerGrantRecord | undefined => {
  const id = fromHex(grantId, 32);
  return state.grants.member(id) ? state.grants.lookup(id) : undefined;
};

const openRoster = (session: Session) => {
  const { clock, progress } = session.context;
  let file = session.store.readRoster();
  const save = (next: Roster): void => {
    file = next;
    session.store.writeRoster(file);
  };
  const entries = (): readonly RosterEntry[] => file.entries;
  const update = (grantId: string, change: (entry: RosterEntry) => RosterEntry): void =>
    save({ ...file, entries: file.entries.map((entry) => (entry.grantId === grantId ? change(entry) : entry)) });
  const upsert = (entry: RosterEntry): void => save({ ...file, entries: [...file.entries.filter((listed) => listed.grantId !== entry.grantId), entry] });
  const oweRotation = (reason: string): void => save({ ...file, rotationOwed: reason });

  // The current secret sealed to a roster entry's read key, only if the record
  // on chain names that key, and handed to the session's courier, the
  // fallback a QR code or link would carry; the mailbox append is the caller's.
  const sealedFor = (entry: RosterEntry, record: LedgerGrantRecord): IssuedResponse => {
    if (entry.readPk === undefined || entry.scope === undefined || entry.slot === undefined) throw new Error(`the roster holds no read key for ${entry.grantId}`);
    const readPk = fromHex(entry.readPk, 32);
    if (hexOf(readPkHash(readPk)) !== hexOf(record.scope.read_pk_hash)) {
      throw new Error(`invalid_request: the roster's read_pk for ${entry.grantId} is not the one its record names`);
    }
    const grantId = fromHex(entry.grantId, 32);
    const scope = scopeFromJson(entry.scope);
    // One sealed message, two transports: the courier first, then the
    // mailbox on chain.
    const parts = sealMailbox(readPk, grantId, session.self, { salt: scope.salt, object: scope.object, rpIdHash: scope.rpIdHash, encSecret: session.encSecret(), ...(scope.caller === undefined ? {} : { caller: scope.caller }) });
    const response: IssuedResponse = { grantId, slot: entry.slot, parts };
    session.courier?.(response);
    return response;
  };

  // Appends entries to the inbox, as one step of progress.
  const appendAll = async (entries: readonly Uint8Array[]): Promise<void> => {
    if (entries.length > 0) await timedStep(progress, 'append-inbox', () => appendEntries(session.calls, entries), { parts: entries.length });
  };

  // One sealed message, two transports: the courier first, then the grant
  // mailbox on chain, which the grantee reads.
  const sealTo = async (entry: RosterEntry, record: LedgerGrantRecord): Promise<IssuedResponse> => {
    const response = sealedFor(entry, record);
    await appendAll(response.parts);
    return response;
  };

  const viewOf = (entry: RosterEntry) => {
    if (entry.readPk === undefined || entry.scope === undefined || entry.slot === undefined) return undefined;
    const scope = scopeFromJson(entry.scope);
    return { grantId: fromHex(entry.grantId, 32), slot: entry.slot, readPk: fromHex(entry.readPk, 32), salt: scope.salt, object: scope.object, rpIdHash: scope.rpIdHash, ...(scope.caller === undefined ? {} : { caller: scope.caller }) };
  };

  // A grant just issued: its response sealed to the agent (the courier gets it
  // first) and its view to every other owner device, appended together.
  const sealAndShare = async (entry: RosterEntry, record: LedgerGrantRecord): Promise<IssuedResponse> => {
    const response = sealedFor(entry, record);
    const view = viewOf(entry);
    const shared = view === undefined ? [] : (await session.otherDeviceReadKeys()).flatMap((readKey) => sealOwnerGrant(readKey, session.self, view));
    await appendAll([...response.parts, ...shared]);
    return response;
  };

  // The view of a grant this device issued, sealed to every other owner
  // device, so it can re-seal to the grant and revoke it; then the debt cleared.
  const shareWithDevices = async (entry: RosterEntry): Promise<void> => {
    const view = viewOf(entry);
    if (view === undefined) return;
    await appendAll((await session.otherDeviceReadKeys()).flatMap((readKey) => sealOwnerGrant(readKey, session.self, view)));
    update(entry.grantId, (shared) => ({ ...shared, deviceSharePending: false }));
  };

  // What a device whose add has landed is owed, through the owner-device
  // mailbox, so it holds the account from the chain alone: the current
  // secret, the attested read keys of this device and every other live one,
  // and the view of every live grant; and every other device is told of its
  // read key. Then the debt is cleared. A device whose add has not landed
  // waits; sealing again after an interruption only repeats messages.
  const welcomeJoining = async (): Promise<void> => {
    for (const joining of session.devicesJoining()) {
      const state = await session.readLedger();
      if (!isLiveDevice(state, session.self, joining.key)) continue;
      const to = joining.readKey;
      const others = (await session.liveAttestations()).filter((attestation) => attestationHex(attestation) !== attestationHex(joining));
      const views = file.entries
        .filter((candidate) => candidate.status === 'issued' && liveRecord(state, candidate.grantId, clock()) !== undefined)
        .flatMap((entry) => viewOf(entry) ?? []);
      const entries = [
        ...sealOwnerSecret(to, session.self, session.encSecret()),
        ...[session.ownAttestation(), ...others].flatMap((attestation) => sealOwnerDevice(to, session.self, attestation)),
        ...views.flatMap((view) => sealOwnerGrant(to, session.self, view)),
        ...others.flatMap((attestation) => sealOwnerDevice(attestation.readKey, session.self, joining)),
      ];
      await timedStep(progress, 'welcome-device', () => appendEntries(session.calls, entries), { parts: entries.length });
      session.clearJoining(joining);
    }
  };

  // Grants another owner device issued, from the owner-device mailbox: each
  // view its record on chain vouches for, not yet in the roster, is listed,
  // issued while its record is live and revoked otherwise.
  const learnFromDevices = (state: Ledger): void => {
    const readSecret = session.deviceReadSecret;
    if (readSecret === undefined) return;
    const listed = new Set(file.entries.map((entry) => entry.grantId));
    const anchorOf = (grantId: Bytes32) => {
      const record = recordOf(state, hexOf(grantId));
      return record === undefined ? undefined : { objectCommit: record.scope.object_commit, rpCommit: record.scope.rp_commit, callerCommit: record.scope.caller_commit, readPkHash: record.scope.read_pk_hash };
    };
    for (const view of grantViewsFrom(readSecret, session.self, inboxEntries(state), anchorOf)) {
      const grantId = hexOf(view.grantId);
      const record = recordOf(state, grantId);
      if (listed.has(grantId) || record === undefined) continue;
      const scope: GrantScope = {
        salt: view.salt,
        withdrawUnshielded: record.scope.op_withdraw_unshielded,
        withdrawShielded: record.scope.op_withdraw_shielded,
        withdrawShieldedToContract: record.scope.op_withdraw_shielded_to_contract,
        read: record.scope.read,
        object: view.object,
        perCallCap: record.scope.per_call_cap,
        cap: record.scope.cap,
        expiresAt: record.scope.expires_at,
        rpIdHash: view.rpIdHash,
        readPkHash: record.scope.read_pk_hash,
        windowLen: record.scope.window_len,
        windowCap: record.scope.window_cap,
        ...(view.caller === undefined ? {} : { caller: view.caller }),
      };
      upsert({ grantId, status: record.active ? 'issued' : 'revoked', slot: view.slot, readPk: hexOf(view.readPk), scope: scopeToJson(scope) });
    }
  };

  // A grant the roster holds as issued that another owner device has revoked
  // since: revoked here too. The device that revoked it owed the rotation
  // after, and made it.
  const settleRevokedElsewhere = (state: Ledger): void => {
    for (const entry of file.entries.filter((candidate) => candidate.status === 'issued')) {
      if (recordOf(state, entry.grantId)?.active === false) update(entry.grantId, (issued) => ({ ...issued, status: 'revoked', resealPending: false }));
    }
  };

  // Every marked grant is re-sealed; one that fails stays marked for the
  // next run, which retries it without rotating again, and the others go on.
  type Reseals = { readonly parts: readonly Uint8Array[]; readonly resealed: readonly RosterEntry[]; readonly lapsed: readonly RosterEntry[]; readonly failures: readonly string[] };

  // The re-seal every marked grant is owed, built; a grant that can't be
  // re-sealed stays marked for the next run, and the others go on.
  const resealsOwed = async (): Promise<Reseals> => {
    const state = await session.readLedger();
    const failures: string[] = [];
    const resealed: RosterEntry[] = [];
    const lapsed: RosterEntry[] = [];
    const parts: Uint8Array[] = [];
    for (const entry of file.entries.filter((candidate) => candidate.resealPending === true)) {
      const record = liveRecord(state, entry.grantId, clock());
      if (record === undefined || entry.status !== 'issued') {
        lapsed.push(entry);
        continue;
      }
      try {
        parts.push(...sealedFor(entry, record).parts);
        resealed.push(entry);
      } catch (error) {
        failures.push(`${entry.grantId}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { parts, resealed, lapsed, failures };
  };

  // Once the re-seals have landed: each grant unmarked. A failure to append
  // never reaches here, so it leaves them all marked, for the next run.
  const resealsDone = ({ resealed, lapsed, failures }: Reseals): void => {
    for (const entry of resealed) {
      progress({ kind: 'resealed', slot: entry.slot });
      update(entry.grantId, (marked) => ({ ...marked, resealPending: false, reseals: (marked.reseals ?? 0) + 1 }));
    }
    for (const entry of lapsed) update(entry.grantId, (marked) => ({ ...marked, resealPending: false }));
    if (failures.length > 0) throw new Error(`re-seals left marked for the next run:\n${failures.join('\n')}`);
  };

  const resealMarked = async (): Promise<void> => {
    const owed = await resealsOwed();
    await appendAll(owed.parts);
    resealsDone(owed);
  };

  // Rotates `enc_key` with every other live, issued read grant marked for a
  // re-seal first. A grant being revoked is never marked.
  const markAndRotate = async (reason: string, exceptGrantId?: string): Promise<void> => {
    const before = await session.readLedger();
    const listed = new Map(file.entries.map((entry) => [entry.grantId, entry] as const));
    for (const [id, record] of before.grants) {
      const liveId = hexOf(id);
      if (liveId === exceptGrantId || !isLiveRecord(before, record, clock()) || isZero(record.scope.read_pk_hash)) continue;
      const entry = listed.get(liveId);
      if (entry === undefined) upsert({ grantId: liveId, status: 'unlisted' });
      else if (entry.status === 'issued') update(liveId, (issued) => ({ ...issued, resealPending: true }));
    }
    for (const entry of file.entries.filter((candidate) => candidate.status === 'unlisted')) {
      progress({ kind: 'unlisted-grant', grantId: entry.grantId });
    }
    await timedStep(progress, 'rotate-enc-key', () => session.rotateOnly(), { reason });
    // Everything the rotation owes the inbox, together: the held coins
    // re-encrypted, the secret to the other devices, and every marked grant's
    // re-seal, in as few transactions as the batch allows.
    const afterRotation = await session.owedAfterRotation();
    const reseals = await resealsOwed();
    await appendAll([...afterRotation.entries, ...reseals.parts]);
    afterRotation.settle();
    progress({ kind: 'reencrypted', coins: afterRotation.reencrypted });
    resealsDone(reseals);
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
  // The responses sealed for issues that had landed, by grant id.
  const settleInterruptedIssues = async (state: Ledger): Promise<ReadonlyMap<string, IssuedResponse>> => {
    const sealed = new Map<string, IssuedResponse>();
    const issuing = file.entries.filter((candidate) => candidate.status === 'issuing');
    if (issuing.length === 0) return sealed;
    const now = Math.floor((await accountReader(session.context.network, session.address).readBlockTime()).getTime() / 1000);
    for (const entry of issuing) {
      const live = liveRecord(state, entry.grantId, clock());
      const record = recordOf(state, entry.grantId);
      const landed = record !== undefined && (entry.issuingFromNonce === undefined || record.issued_at >= BigInt(entry.issuingFromNonce));
      if (live !== undefined) {
        sealed.set(entry.grantId, await sealTo(entry, live));
        update(entry.grantId, (issued) => ({ ...issued, status: 'issued', deviceSharePending: true }));
        progress({ kind: 'interrupted-issue', slot: entry.slot, outcome: 'sealed' });
      } else if (landed) {
        update(entry.grantId, (lapsed) => ({ ...lapsed, status: 'issued' }));
        progress({ kind: 'interrupted-issue', slot: entry.slot, outcome: 'lapsed' });
      } else if (entry.issuingSince === undefined) {
        update(entry.grantId, (unstamped) => ({ ...unstamped, issuingSince: secondsOf(clock) }));
      } else if (!issueCouldStillLand(entry.issuingSince, now)) {
        update(entry.grantId, (lost) => ({ ...lost, status: 'abandoned' }));
        progress({ kind: 'interrupted-issue', slot: entry.slot, outcome: 'abandoned' });
      }
    }
    return sealed;
  };

  // Returns the responses it sealed for issues that had landed, by grant id.
  const finishInterrupted = async (): Promise<ReadonlyMap<string, IssuedResponse>> => {
    let state = await session.readLedger();
    learnFromDevices(state);
    settleRevokedElsewhere(state);
    await welcomeJoining();
    const sealed = await settleInterruptedIssues(state);
    for (const entry of file.entries.filter((candidate) => candidate.deviceSharePending === true)) await shareWithDevices(entry);
    for (const entry of file.entries.filter((candidate) => candidate.status === 'revoking')) {
      if (recordOf(state, entry.grantId)?.active !== true) continue;
      oweRotation('rotate after a retried revocation');
      await timedStep(progress, 'revoke-grant', () => session.calls.revokeGrant(fromHex(entry.grantId, 32)), { reason: 'retried' });
      state = await session.readLedger();
    }
    if (file.entries.some((entry) => entry.status === 'revoking') && file.rotationOwed === undefined) oweRotation('rotation owed by an interrupted revocation');
    await settleOwedRotation();
    await resealMarked();
    return sealed;
  };

  return { entries, update, upsert, sealTo, sealAndShare, shareWithDevices, rotateAndReseal, oweRotation, settleOwedRotation, finishInterrupted };
};

// What a revocation names: one revocable grant, by grant id or by a slot that
// holds exactly one; or, when the id or slot names only grants the roster
// already holds as revoked, those. A revocation an interrupted run left owing
// its rotation is finished before the target is looked for, so naming that
// grant again finds it revoked, and says so. A grant the roster holds as
// revoked but the chain holds as active (issued again under its id from
// another copy of the roster) is revocable: the chain is what spends.
export type RevocationTarget = { readonly entry: RosterEntry } | { readonly alreadyRevoked: readonly string[] };

// A grant's id: 32 bytes of hex.
const GRANT_ID = /^[0-9a-fA-F]{64}$/;

export const revocationTarget = (entries: readonly RosterEntry[], grantIdOrSlot: string, isActiveOnChain: (grantId: string) => boolean): RevocationTarget => {
  const named = entries.filter((entry) => entry.grantId === grantIdOrSlot || String(entry.slot) === grantIdOrSlot);
  const revocable = named.filter(
    (entry) => entry.status === 'issued' || entry.status === 'issuing' || entry.status === 'revoking' || entry.status === 'unlisted' || (entry.status === 'revoked' && isActiveOnChain(entry.grantId)),
  );
  const byId = revocable.find((entry) => entry.grantId === grantIdOrSlot);
  if (byId !== undefined) return { entry: byId };
  if (revocable.length === 1 && revocable[0] !== undefined) return { entry: revocable[0] };
  if (revocable.length > 1) throw new Error(`slot ${grantIdOrSlot} holds ${revocable.length} grants: name one by id (${revocable.map((entry) => entry.grantId).join(', ')})`);
  const revoked = named.filter((entry) => entry.status === 'revoked').map((entry) => entry.grantId);
  if (revoked.length > 0) return { alreadyRevoked: revoked };
  // A grant live on chain that the roster does not hold (issued from another
  // copy of the records): revoking needs only its id.
  if (GRANT_ID.test(grantIdOrSlot) && isActiveOnChain(grantIdOrSlot.toLowerCase())) return { entry: { grantId: grantIdOrSlot.toLowerCase(), status: 'unlisted' } };
  throw new Error(`the roster holds no revocable grant ${grantIdOrSlot}`);
};

// What a revocation did: the grants it revoked, and those it was named for
// that were revoked already.
export type Revocation = { readonly revoked: readonly Bytes32[]; readonly alreadyRevoked: readonly string[] };

// Finishes what an interrupted run left, on its own: used before a step whose
// outcome must not be confounded by a rotation, such as a payment proved
// before an interrupted revocation and submitted after it.
export const finishInterrupted = async (session: Session): Promise<void> => {
  await openRoster(session).finishInterrupted();
};

// An issued grant: its response, the scope on chain, and whether it was
// issued by an earlier run that was interrupted after its issue landed, in
// which case the scope is that run's, not the terms asked for now.
export type IssuedGrant = IssuedResponse & { readonly scope: GrantScope; readonly resumed: boolean };

export const issueReadGrant = async (session: Session, request: GrantRequest, terms: ScopeTerms, salt: Bytes32): Promise<IssuedGrant> => {
  const roster = openRoster(session);

  if (request.account !== session.address) throw new Error('the request names another account');
  if (request.caller !== undefined && !supportsCallerPin()) {
    throw new CallerPinUnsupportedError(`this build of the account (${ACCOUNT_BUILD_NAME}) pins no caller: the request names the calling contract ${hexOf(request.caller)}`);
  }
  if (!terms.read) throw new Error('a read grant must carry read');
  const keyProblem = keyRefusal(request.granteeKey);
  if (keyProblem !== undefined) throw new Error(`invalid_request: ${keyProblem}`);
  const readProblem = readPkRefusal(request.readPk);
  if (readProblem !== undefined) throw new Error(`invalid_request: ${readProblem}`);
  const scope: GrantScope = { ...terms, salt, readPkHash: readPkHash(request.readPk) };
  const ruleProblem = issueRuleRefusal(scope);
  if (ruleProblem !== undefined) throw new Error(`invalid_request: ${ruleProblem}`);
  const grantId = hexOf(grantIdFor(session.self, request.granteeKey, request.clientId, request.slot));

  // An earlier run issued this grant and was interrupted before sealing its
  // view: finishing that run seals it, and the grant is issued. Rotating and
  // issuing again would blind that view and be refused (grant already active).
  const resumed = (await roster.finishInterrupted()).get(grantId);
  const resumedEntry = roster.entries().find((listed) => listed.grantId === grantId);
  if (resumed !== undefined && resumedEntry?.scope !== undefined) return { ...resumed, scope: scopeFromJson(resumedEntry.scope), resumed: true };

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
    issuingSince: secondsOf(session.context.clock),
    issuingFromNonce: authNonce.toString(),
  };
  roster.upsert(entry);
  await timedStep(session.context.progress, 'issue-grant', () => session.calls.issueGrant(fromHex(grantId, 32), scope));
  const record = liveRecord(await session.readLedger(), grantId, session.context.clock());
  if (record === undefined) throw new Error('the issued grant is not live on chain');
  // The response to the agent and the grant's view to every other owner
  // device, together. Interrupted before they land, the grant is still
  // `issuing`, and the next run seals and shares it (finishInterrupted).
  const response = await roster.sealAndShare(entry, record);
  roster.update(grantId, (issuing) => ({ ...issuing, status: 'issued', deviceSharePending: false }));
  return { ...response, scope, resumed: false };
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
  for (const entry of entries) roster.upsert({ ...entry, status: 'revoking' });
  roster.oweRotation(entries.length === 1 ? 'rotate after revocation' : `rotate after ${entries.length} revocations`);
  const grantIds = entries.map((entry) => fromHex(entry.grantId, 32));
  for (const grantId of grantIds) await timedStep(session.context.progress, 'revoke-grant', () => session.calls.revokeGrant(grantId));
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

// The live read grants in `state` that may spend and are spent to their cap
// at `now`: they can never pay again, yet every rotation still re-seals to
// them. The owner holds each grant's salt in the roster, so whether the
// record's spent commitment opens at the cap is exact, not a guess.
export const exhaustedGrants = (state: Ledger, roster: Roster, now: Date): readonly RosterEntry[] =>
  roster.entries.filter((entry) => {
    if (entry.status !== 'issued' || entry.scope === undefined) return false;
    const record = liveRecord(state, entry.grantId, now);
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
  await timedStep(session.context.progress, 'revoke-all-grants', () => session.calls.revokeAllGrants());
  await roster.settleOwedRotation();
};

// MIP-0013: another device added to the account by one already on it, named
// by its attestation of its read key, which its device code carries. The
// contract adds only JubJub devices. Once the add lands the new device is
// owed the account through the chain (the roster's welcome): its secret,
// the devices' read keys and the grants' views, so it needs nothing handed
// over; the debt is recorded before the add is submitted, so an interruption
// still ends with it paid. Adding a device owes no rotation. Its read key is
// kept, so every later rotation reaches it.
export const addOwnerDevice = async (session: Session, attestation: ReadKeyAttestation): Promise<void> => {
  if (attestation.key.arm !== 'v1') throw new Error('invalid_request: the account adds only JubJub owner devices');
  if (!verifyReadKeyAttestation(attestation)) throw new Error('invalid_request: the device code is not signed by the device it names');
  session.ownAttestation();
  const roster = openRoster(session);
  await roster.finishInterrupted();
  session.listDeviceAttestation(attestation);
  session.oweJoining(attestation);
  const newPk = attestation.key.pk;
  await timedStep(session.context.progress, 'add-device', () => session.calls.addDevice(newPk));
  await roster.finishInterrupted();
};

export class NotYetJoinedError extends Error {
  override readonly name = 'NotYetJoinedError';
}

// A device another one added, taking the account from the chain alone: its
// records are built from what the adding device sealed to its read key (the
// current secret, which must be the key on chain, and the other devices'
// attested read keys), then a session learns the grants' views. Throws
// NotYetJoinedError until the device is live and the secret has reached it.
export const joinAccountOver = async <C extends Connection>(connection: C, store: OwnerStore, device: OwnerDevice, readSecret: Bytes32): Promise<Session> => {
  if (store.readOwner() !== undefined) throw new Error('the owner store already holds an account');
  const state = await connection.readLedger();
  const { self } = connection;
  if (!isLiveDevice(state, self, deviceKeyOf(device))) throw new NotYetJoinedError('this device is not on the account yet: add it from a device on the account');
  const secret = currentSecretFrom(readSecret, self, inboxEntries(state), state.enc_key);
  if (secret === undefined) throw new NotYetJoinedError("the account's secret has not reached this device yet");
  const ownReadKey = hexOf(x25519PublicOf(readSecret));
  const attestations = deviceReadKeysFrom(readSecret, self, inboxEntries(state), (key) => isLiveDevice(state, self, key));
  const record: OwnerRecord = {
    contractAddress: connection.address,
    encryptionSecret: hexOf(secret),
    deviceReadKeys: [ownReadKey],
    deviceAttestations: attestations.map(attestationHex),
  };
  store.writeOwner(record);
  const session = await openSessionOver(connection, store, device, { deviceReadSecret: readSecret });
  await openRoster(session).finishInterrupted();
  return session;
};

export class OwnDeviceRemovalError extends Error {
  override readonly name = 'OwnDeviceRemovalError';
}

// What removing a device did: removed it now, or found it removed already by
// an earlier run, whose rotation is settled either way.
export type DeviceRemoval = { readonly removed: boolean };

// MIP-0013: a device removed by another on the account, as a lost device is.
// The removed device knew the account's encryption secret, so the secret is
// rotated after, as a revocation's is, and re-sealed to every live grant: the
// rotation is owed in the roster before the removal is submitted, so an
// interruption at any point still ends with it done. A device already
// removed (an earlier run's removal landed) owes only that rotation. The
// device removing is never the one removed, and never the last (AUTH-5).
// Its read key is dropped first, so the rotation's secret is never sealed to it.
export const removeOwnerDevice = async (session: Session, key: DeviceKey, readKey: Bytes32): Promise<DeviceRemoval> => {
  const roster = openRoster(session);
  await roster.finishInterrupted();
  if (session.device.arm === key.arm && session.device.pk.x === key.pk.x && session.device.pk.y === key.pk.y) {
    throw new OwnDeviceRemovalError('a device does not remove itself: remove it from another device on the account');
  }
  session.dropDeviceReadKey(hexOf(readKey));
  const state = await session.readLedger();
  let entry: Bytes32;
  try {
    entry = liveDeviceEntry(state, session.self, key);
  } catch (error) {
    if (!(error instanceof DeviceNotOnAccountError)) throw error;
    // Removed already, by a run that stopped before its rotation, which the roster still owes.
    await roster.settleOwedRotation();
    return { removed: false };
  }
  roster.oweRotation('rotate after device removal');
  await timedStep(session.context.progress, 'remove-device', () => session.calls.removeDevice(entry));
  await roster.settleOwedRotation();
  return { removed: true };
};

