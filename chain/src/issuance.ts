// The owner's side of issuing a read-bearing grant (grants draft sections
// 5.1, 8 and 9.6), and the roster of read grants the owner keeps:
// 1. finish what an interrupted issuance left: seal the view of a grant that
//    landed, and re-seal to every grant still marked for it;
// 2. validate the request: the grantee key (section 3.3), read_pk (8.1) and
//    the issue rules (5.1), before any transaction;
// 3. rotate before share (8.2): mark every other live read grant for a
//    re-seal, rotate `enc_key`, re-encrypt live holdings, then re-seal each to
//    the key its record's `read_pk_hash` names (8.5). A live read grant the
//    roster does not know is marked as requiring reconnection;
// 4. issue under the boot device, and seal the view to the request's read_pk.
//
// The roster is written before each step it records, so a crash between
// steps leaves every blinded grant marked, never silently blinded.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  type Bytes32,
  type GrantScope,
  fromHex,
  grantIdFor,
  hexOf,
  issueArguments,
  issueCall,
  issueRuleRefusal,
  keyRefusal,
  readPkHash,
  readPkRefusal,
  sealView,
} from '../../src/index.ts';
import type { GrantRecord as LedgerGrantRecord, Ledger } from '../managed/Account/contract/index.js';
import { type GrantRequest, type GrantResponse, type ScopeJson, scopeFromJson, scopeToJson, writeGrantResponse } from './agent.ts';
import { timed } from './connect.ts';
import type { Session } from './session.ts';

const ROSTER = new URL('../.state/roster.json', import.meta.url);

// `issuing` is written before `issue_grant` is submitted, `issued` once it
// lands; `unlisted` is a live read grant found on chain that the roster held
// no key for, which the owner must reconnect (section 8 item 2).
const ROSTER_STATUSES = ['issuing', 'issued', 'unlisted'] as const;
type RosterStatus = (typeof ROSTER_STATUSES)[number];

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

const readRoster = (): readonly RosterEntry[] =>
  existsSync(ROSTER) ? JSON.parse(readFileSync(ROSTER, 'utf8')).map((entry: RosterEntry) => ({ ...entry, status: entry.status ?? 'issued' })) : [];

const writeRoster = (roster: readonly RosterEntry[]): void => writeFileSync(ROSTER, JSON.stringify(roster, null, 2), { mode: 0o600 });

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

export const issueReadGrant = async (session: Session, request: GrantRequest, terms: ScopeTerms, salt: Bytes32): Promise<GrantResponse> => {
  const { account, self } = session;
  let roster = readRoster();
  const save = (next: readonly RosterEntry[]): void => {
    roster = next;
    writeRoster(roster);
  };
  const update = (grantId: string, change: (entry: RosterEntry) => RosterEntry): void =>
    save(roster.map((entry) => (entry.grantId === grantId ? change(entry) : entry)));

  // Seals the current secret to a roster entry's read key, only if the record
  // on chain names that key.
  const sealTo = (entry: RosterEntry, record: LedgerGrantRecord): GrantResponse => {
    if (entry.readPk === undefined || entry.scope === undefined || entry.slot === undefined) throw new Error(`the roster holds no read key for ${entry.grantId}`);
    const readPk = fromHex(entry.readPk, 32);
    if (hexOf(readPkHash(readPk)) !== hexOf(record.scope.read_pk_hash)) throw new Error(`invalid_request: the roster's read_pk for ${entry.grantId} is not the one its record names`);
    const response = { grantId: fromHex(entry.grantId, 32), slot: entry.slot, scope: scopeFromJson(entry.scope), view: sealView(readPk, fromHex(entry.grantId, 32), self, session.encSecret()) };
    writeGrantResponse(response);
    return response;
  };

  const resealMarked = async (): Promise<void> => {
    const state = await session.readLedger();
    for (const entry of roster.filter((candidate) => candidate.resealPending === true)) {
      const record = liveRecord(state, entry.grantId);
      if (record !== undefined) {
        sealTo(entry, record);
        console.log(`  re-sealed the current secret to the live read grant at slot ${entry.slot}`);
      }
      update(entry.grantId, (marked) => ({ ...marked, resealPending: false, reseals: (marked.reseals ?? 0) + (record === undefined ? 0 : 1) }));
    }
  };

  // Step 1: what an interrupted issuance left.
  {
    const state = await session.readLedger();
    for (const entry of roster.filter((candidate) => candidate.status === 'issuing')) {
      const record = liveRecord(state, entry.grantId);
      if (record === undefined) continue;
      sealTo(entry, record);
      update(entry.grantId, (issuing) => ({ ...issuing, status: 'issued' }));
      console.log(`  sealed the view of the grant at slot ${entry.slot}, which landed in an interrupted run`);
    }
    await resealMarked();
  }

  // Step 2.
  if (request.account !== session.address) throw new Error('the request names another account');
  if (!terms.read) throw new Error('a read grant must carry read');
  const keyProblem = keyRefusal({ arm: 'v1', pk: request.granteePk });
  if (keyProblem !== undefined) throw new Error(`invalid_request: ${keyProblem}`);
  const readProblem = readPkRefusal(request.readPk);
  if (readProblem !== undefined) throw new Error(`invalid_request: ${readProblem}`);
  const scope: GrantScope = { ...terms, salt, readPkHash: readPkHash(request.readPk) };
  const ruleProblem = issueRuleRefusal(scope);
  if (ruleProblem !== undefined) throw new Error(`invalid_request: ${ruleProblem}`);
  const grantId = hexOf(grantIdFor(self, { arm: 'v1', pk: request.granteePk }, request.clientId, request.slot));

  // Step 3: every live read grant on chain is marked before the rotation
  // blinds it; one the roster holds no key for is surfaced for reconnection.
  const before = await session.readLedger();
  const listed = new Set(roster.map((entry) => entry.grantId));
  for (const [id, record] of before.grants) {
    const liveId = hexOf(id);
    if (liveId === grantId || !isLiveRecord(before, record) || isZero(record.scope.read_pk_hash)) continue;
    if (listed.has(liveId)) update(liveId, (entry) => ({ ...entry, resealPending: entry.status !== 'unlisted' }));
    else save([...roster, { grantId: liveId, status: 'unlisted' }]);
  }
  for (const entry of roster.filter((candidate) => candidate.status === 'unlisted')) {
    console.log(`  the live read grant ${entry.grantId} is not in the roster: it requires reconnection`);
  }
  const reencrypted = await timed('rotate before share: rotate_enc_key_with_jubjub and re-encryption', () => session.rotateEncKey());
  console.log(`  re-encrypted ${reencrypted} held coin(s) under the new enc_key`);
  await resealMarked();

  // Step 4.
  save([
    ...roster.filter((entry) => entry.grantId !== grantId),
    { grantId, status: 'issuing', slot: request.slot, readPk: hexOf(request.readPk), scope: scopeToJson(scope), reseals: 0 },
  ]);
  const id = fromHex(grantId, 32);
  await timed('issue_grant_with_jubjub', () =>
    session.asDevice(issueCall(id, scope), (auth) => account.callTx.issue_grant_with_jubjub(...issueArguments(id, scope), ...auth)),
  );
  const record = liveRecord(await session.readLedger(), grantId);
  if (record === undefined) throw new Error('the issued grant is not live on chain');
  const response = sealTo(roster.find((entry) => entry.grantId === grantId) ?? { grantId, status: 'issuing' }, record);
  update(grantId, (entry) => ({ ...entry, status: 'issued' }));
  return response;
};
