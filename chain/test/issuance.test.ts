// When an interrupted `issue_grant` can no longer land: midnight-js builds
// every contract call to expire an hour after it is built, and the node
// refuses it after that, judged by block time. Until then a roster entry left
// `issuing` with no grant on chain may still be in flight; after it, the entry
// is abandoned.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type GrantRequest, k1PublicKey, k1SecretKey } from '@kuiralabs/midnight-account';
import { ISSUE_WINDOW_SECONDS, issueCouldStillLand, revocationTarget, termsFor } from '../src/issuance.ts';
import type { RosterEntry } from '../src/ownerStore.ts';

const STARTED = 1_790_000_000;

describe('an interrupted issue', () => {
  it('may still land within the hour its call is valid for, and a margin', () => {
    assert.equal(issueCouldStillLand(STARTED, STARTED), true);
    assert.equal(issueCouldStillLand(STARTED, STARTED + 60 * 60), true);
    assert.equal(issueCouldStillLand(STARTED, STARTED + ISSUE_WINDOW_SECONDS), true);
  });

  it('can no longer land once that window has passed', () => {
    assert.equal(issueCouldStillLand(STARTED, STARTED + ISSUE_WINDOW_SECONDS + 1), false);
  });

  it('covers more than the call is valid for', () => {
    assert.ok(ISSUE_WINDOW_SECONDS > 60 * 60);
  });
});

// What a revocation names, from the roster: as the rig's account held it
// after a revoke whose rotation was finished by the next run, slot 1 holding
// two revoked grants beside the others.
describe('what a revocation names', () => {
  const id = (byte: string): string => byte.repeat(32);
  const roster: readonly RosterEntry[] = [
    { grantId: id('aa'), status: 'revoked', slot: 1 },
    { grantId: id('c0'), status: 'revoked', slot: 1 },
    { grantId: id('b1'), status: 'issued', slot: 2 },
    { grantId: id('b2'), status: 'issued', slot: 3 },
    { grantId: id('b3'), status: 'issued', slot: 3 },
    { grantId: id('d4'), status: 'revoking', slot: 4 },
  ];
  // The chain as the roster has it: no grant it holds as revoked is active.
  const nothingActive = (): boolean => false;

  it('is a revocable grant by its id, or by a slot that holds exactly one', () => {
    assert.deepEqual(revocationTarget(roster, id('b2'), nothingActive), { entry: roster[3] });
    assert.deepEqual(revocationTarget(roster, '2', nothingActive), { entry: roster[2] });
    assert.deepEqual(revocationTarget(roster, '4', nothingActive), { entry: roster[5] });
  });

  it('is refused for a slot holding more than one revocable grant, naming them', () => {
    assert.throws(() => revocationTarget(roster, '3', nothingActive), new RegExp(`slot 3 holds 2 grants: name one by id \\(${id('b2')}, ${id('b3')}\\)`));
  });

  it('is the grants already revoked, when the id or slot names only those', () => {
    assert.deepEqual(revocationTarget(roster, id('c0'), nothingActive), { alreadyRevoked: [id('c0')] });
    assert.deepEqual(revocationTarget(roster, '1', nothingActive), { alreadyRevoked: [id('aa'), id('c0')] });
  });

  it('is a grant the roster holds as revoked that the chain holds as active, issued again from another copy of the roster', () => {
    assert.deepEqual(revocationTarget(roster, id('c0'), (grantId) => grantId === id('c0')), { entry: roster[1] });
    assert.deepEqual(revocationTarget(roster, '1', (grantId) => grantId === id('c0')), { entry: roster[1] });
  });

  it('prefers the revocable grant at a slot that also holds revoked ones', () => {
    const reissued: readonly RosterEntry[] = [...roster, { grantId: id('e5'), status: 'issued', slot: 1 }];
    assert.deepEqual(revocationTarget(reissued, '1', nothingActive), { entry: reissued[6] });
  });

  it('is a grant live on chain the roster does not hold, issued by another owner device, by its id alone', () => {
    assert.deepEqual(revocationTarget(roster, id('9a'), (grantId) => grantId === id('9a')), { entry: { grantId: id('9a'), status: 'unlisted' } });
    assert.throws(() => revocationTarget(roster, id('9a'), nothingActive), /the roster holds no revocable grant/);
  });

  it('is refused when the roster holds nothing by that id or slot', () => {
    assert.throws(() => revocationTarget(roster, '9', nothingActive), /the roster holds no revocable grant 9/);
    assert.throws(() => revocationTarget([{ grantId: id('f6'), status: 'abandoned', slot: 9 }], '9', nothingActive), /the roster holds no revocable grant 9/);
  });
});

// The terms the owner issues on an agent's request (grants draft section 9):
// the payee it names, and the calling contract it pins, if any.
describe("the terms for an agent's request", () => {
  const request = (caller?: Uint8Array): GrantRequest => ({
    account: '5e'.repeat(32),
    clientId: 'mais:bench-agent',
    slot: 0,
    granteeKey: { arm: 'k1', pk: k1PublicKey(k1SecretKey()), envelope: 0 },
    readPk: new Uint8Array(32).fill(0x11),
    payTo: new Uint8Array(32).fill(0x22),
    payToKind: 3,
    ...(caller === undefined ? {} : { caller }),
  });
  const limits = { color: new Uint8Array(32), maxCoinValue: 1000n, perCallCap: 100n, cap: 500n, expiresInSeconds: 3600 };

  it('pin the caller the request names, and none when it names none', () => {
    const caller = new Uint8Array(32).fill(0x5e);
    assert.deepEqual(termsFor(request(caller), limits, new Date(STARTED * 1000)).caller, caller);
    assert.equal('caller' in termsFor(request(), limits, new Date(STARTED * 1000)), false);
  });
});
