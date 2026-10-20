// Passport's 34 scoped-grant vectors, digested by this contract's own compiled
// pure circuits (contract/Account.compact), whose names are the vectors'
// circuit names. With test/vectors.test.ts, which checks the TypeScript
// recipes against the same vectors, this is the three-way agreement the
// grants draft's Testing item 5 asks for: Passport's compiled contract, an
// independent recipe, and an independent compiled contract.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type LifecycleCall, type Signer, callerCommitOf, hexOf, pointCoordinates } from '../../src/index.ts';
import { pureCircuits } from '../../contract/managed/Account/contract/index.js';
import { type ParsedVector, type Vector, parseVector } from '../vectorCases.ts';
import passport from '../fixtures/passport-grants-v3.json' with { type: 'json' };
import { toRuntimeCoin, toRuntimePoint, toRuntimeSecp256k1 } from './runtime.ts';

const vectors: readonly Vector[] = passport.vectors;

const grantChallenge = (parsed: Extract<ParsedVector, { kind: 'grant_challenge' }>): Uint8Array => {
  const { signer, call } = parsed;
  const { grantId, issuedAt, nonce } = parsed.grant;
  const address = { bytes: parsed.self };
  if (call.operation === 'withdraw_unshielded') {
    if (signer.arm === 'k1') {
      return pureCircuits.challenge_withdraw_unshielded_with_grant_k256(address, ...pointCoordinates(signer.pk), grantId, issuedAt, call.color, call.amount, call.recipient, nonce);
    }
    return pureCircuits.challenge_withdraw_unshielded_with_grant_jubjub(
      address, toRuntimePoint(signer.sigR), toRuntimePoint(signer.pk), grantId, issuedAt, call.color, call.amount, call.recipient, nonce, signer.grindNonce,
    );
  }
  const shielded = [call.recipient, call.color, call.amount, call.changeEntry, call.encPk, toRuntimeCoin(call.coin)] as const;
  if (signer.arm === 'k1') {
    const k1 = [address, ...pointCoordinates(signer.pk), grantId, issuedAt, ...shielded, nonce] as const;
    return call.operation === 'withdraw_shielded'
      ? pureCircuits.challenge_withdraw_shielded_with_grant_k256(...k1)
      : pureCircuits.challenge_withdraw_shielded_to_contract_with_grant_k256(...k1);
  }
  const v1 = [address, toRuntimePoint(signer.sigR), toRuntimePoint(signer.pk), grantId, issuedAt, ...shielded, nonce, signer.grindNonce] as const;
  return call.operation === 'withdraw_shielded'
    ? pureCircuits.challenge_withdraw_shielded_with_grant_jubjub(...v1)
    : pureCircuits.challenge_withdraw_shielded_to_contract_with_grant_jubjub(...v1);
};

const deviceChallenge = (parsed: Extract<ParsedVector, { kind: 'device_challenge' }>): Uint8Array => {
  const { signer, call, authNonce } = parsed;
  const address = { bytes: parsed.self };
  if (signer.arm === 'k1') {
    const key = [address, ...pointCoordinates(signer.pk)] as const;
    switch (call.circuit) {
      case 'issue_grant':
        return pureCircuits.challenge_issue_grant_with_k256(...key, call.grantId, call.scopeDigest, authNonce);
      case 'revoke_grant':
        return pureCircuits.challenge_revoke_grant_with_k256(...key, call.grantId, authNonce);
      case 'revoke_all_grants':
        return pureCircuits.challenge_revoke_all_grants_with_k256(...key, authNonce);
    }
  } else {
    return jubjubDeviceChallenge(parsed.self, signer, call, authNonce);
  }
};

const jubjubDeviceChallenge = (self: Uint8Array, signer: Extract<Signer, { arm: 'v1' }>, call: LifecycleCall, authNonce: bigint): Uint8Array => {
  const key = [{ bytes: self }, toRuntimePoint(signer.sigR), toRuntimePoint(signer.pk)] as const;
  switch (call.circuit) {
    case 'issue_grant':
      return pureCircuits.challenge_issue_grant_with_jubjub(...key, call.grantId, call.scopeDigest, authNonce, signer.grindNonce);
    case 'revoke_grant':
      return pureCircuits.challenge_revoke_grant_with_jubjub(...key, call.grantId, authNonce, signer.grindNonce);
    case 'revoke_all_grants':
      return pureCircuits.challenge_revoke_all_grants_with_jubjub(...key, authNonce, signer.grindNonce);
  }
};

// The digest this contract's compiled circuit gives for a parsed vector.
const compiledDigest = (parsed: ParsedVector): Uint8Array => {
  switch (parsed.kind) {
    case 'grant_id': {
      const { key } = parsed;
      const address = { bytes: parsed.self };
      return key.arm === 'k1'
        ? pureCircuits.derive_grant_id_with_k256(address, toRuntimeSecp256k1(key.pk), BigInt(key.envelope), parsed.originHash, BigInt(parsed.slot))
        : pureCircuits.derive_grant_id_with_jubjub(address, toRuntimePoint(key.pk), parsed.originHash, BigInt(parsed.slot));
    }
    case 'object_commit': {
      const { object } = parsed;
      return pureCircuits.derive_grant_object_commit(parsed.salt, object.color, BigInt(object.recipientKind), object.recipient, object.maxCoinValue);
    }
    case 'spent_commit':
      return pureCircuits.derive_grant_spent_commit(parsed.salt, parsed.spent);
    case 'rp_commit':
      return pureCircuits.derive_grant_rp_commit(parsed.salt, parsed.rpIdHash);
    case 'scope_digest': {
      const { scope } = parsed;
      return pureCircuits.derive_grant_scope_digest(
        scope.salt,
        scope.withdrawUnshielded, scope.withdrawShielded, scope.withdrawShieldedToContract, scope.read,
        scope.object.color, BigInt(scope.object.recipientKind), scope.object.recipient, scope.object.maxCoinValue,
        scope.perCallCap, scope.cap, scope.expiresAt,
        scope.rpIdHash, scope.readPkHash, scope.windowLen, scope.windowCap,
        callerCommitOf(scope.salt, scope.caller),
      );
    }
    case 'caller_commit':
      return pureCircuits.derive_grant_caller_commit(parsed.salt, { is_some: true, value: { bytes: parsed.caller } });
    case 'envelope_digest':
      return pureCircuits.envelope_digest(BigInt(parsed.envelope), parsed.h);
    case 'grant_challenge':
      return grantChallenge(parsed);
    case 'device_challenge':
      return deviceChallenge(parsed);
  }
};

describe("Passport's vectors, digested by this contract's compiled circuits", () => {
  for (const vector of vectors) {
    it(`${vector.name} (${vector.circuit})`, () => {
      assert.equal(hexOf(compiledDigest(parseVector(vector))), vector.digest);
    });
  }
});
