// One grant end to end, from the origin string to a verified signature,
// computed only with the recipes. Passport's values appear only as the
// expected results, never as intermediate inputs: a wrong grant_id or
// scope digest would break every later link.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type GrantCall,
  type GrantScope,
  type K1GrantKey,
  type Signer,
  fromHex,
  grantChallengePreimage,
  grantIdPreimage,
  hexOf,
  k1SignatureFromWire,
  lifecycleChallengePreimage,
  originHash,
  pointFromWire,
  scopeDigestPreimage,
  sha256,
  verifyK1,
} from '../src/grants/index.ts';
import { fixtureKeyHex, k1SignatureCase } from './vectorCases.ts';
import passport from './fixtures/passport-grants-e1.json' with { type: 'json' };

const { fixtures } = passport;
const self = fromHex(fixtures.self, 32);
const k1: Signer = { arm: 'k1', pk: pointFromWire('k1', fixtureKeyHex('k1')) };
const grantee: K1GrantKey = { arm: 'k1', pk: k1.pk, envelope: 0 };
const expected = (name: string, circuit: string): string => {
  const vector = passport.vectors.find((v) => v.name === name && v.circuit === circuit);
  if (vector === undefined) throw new Error(`no vector ${name} / ${circuit}`);
  return vector.digest;
};

describe('a k1 grant from origin to signature', () => {
  const origin = originHash(fixtures.origin);
  const grantId = sha256(grantIdPreimage(self, grantee, origin, 0));
  const scope: GrantScope = {
    salt: fromHex(fixtures.scope_salt, 32),
    withdrawUnshielded: true,
    withdrawShielded: false,
    withdrawShieldedToContract: false,
    read: true,
    object: { color: fromHex(fixtures.color, 32), recipientKind: 1, recipient: fromHex(fixtures.recipients.user_address, 32), maxCoinValue: 5_000_000n },
    perCallCap: 1000n,
    cap: 450n,
    expiresAt: 1_800_000_000n,
    rpIdHash: new Uint8Array(32),
    readPkHash: fromHex(fixtures.read_pk_hash, 32),
    windowLen: 0n,
    windowCap: 0n,
  };
  const scopeDigest = sha256(scopeDigestPreimage(scope));

  it('the owner device signs issue_grant over the derived grant_id and scope digest', () => {
    const challenge = sha256(lifecycleChallengePreimage(self, k1, { circuit: 'issue_grant', grantId, scopeDigest }, 1n));
    assert.equal(hexOf(challenge), expected('pinned', 'challenge_issue_grant_with_k256'));
  });

  it('the grantee spends 200 under that grant; of the two signatures, only the one under its own envelope verifies', () => {
    const call: GrantCall = { operation: 'withdraw_unshielded', color: scope.object.color, amount: 200n, recipient: scope.object.recipient };
    const challenge = sha256(grantChallengePreimage(self, k1, { grantId, issuedAt: 1n, nonce: 0n }, call));
    for (const signature of passport.signatures.filter((s) => s.arm === 'k1').map(k1SignatureCase)) {
      assert.deepEqual(challenge, signature.challenge);
      assert.equal(verifyK1(grantee, challenge, k1SignatureFromWire(signature.sigLe)), signature.envelope === grantee.envelope);
    }
  });
});
