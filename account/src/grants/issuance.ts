// The owner's client and the grantee around one grant (grants draft sections
// 4.2, 4.3, 6.1 and 9.6): the grant_id a grantee key at an origin and slot
// gives, the `issue_grant` arguments and device call a plaintext scope gives,
// and the openings every grant twin takes after the key.

import { type Bytes32, sha256 } from '../crypto/bytes.ts';
import { type DeviceCall, type GrantKey, type GrantScope, grantIdPreimage, originHash, scopeDigestPreimage } from './recipes.ts';

export const grantIdFor = (self: Bytes32, key: GrantKey, clientId: string, slot = 0): Bytes32 =>
  sha256(grantIdPreimage(self, key, originHash(clientId), slot));

export const issueCall = (grantId: Bytes32, scope: GrantScope): DeviceCall => ({
  circuit: 'issue_grant',
  grantId,
  scopeDigest: sha256(scopeDigestPreimage(scope)),
});

// The plaintext scope as `issue_grant_with_<a>` takes it, in section 4.2's
// order, after the grant_id: four flags, color, recipient_kind, recipient,
// max_coin_value, rp_id_hash, per_call_cap, cap, expires_at, read_pk_hash,
// window_len, window_cap, then the caller revision's caller, as the
// contract's Maybe<ContractAddress>, and scope_salt.
export type CallerArgument = { readonly is_some: boolean; readonly value: { readonly bytes: Bytes32 } };
export type IssueArguments = readonly [
  Bytes32, boolean, boolean, boolean, boolean, Bytes32, bigint, Bytes32, bigint, Bytes32, bigint, bigint, bigint, Bytes32, bigint, bigint, CallerArgument, Bytes32,
];

// An absent caller is the zero address, as the contract's `none` carries it.
export const callerArgument = (caller: Bytes32 | undefined): CallerArgument =>
  caller === undefined ? { is_some: false, value: { bytes: new Uint8Array(32) } } : { is_some: true, value: { bytes: caller } };

export const issueArguments = (grantId: Bytes32, scope: GrantScope): IssueArguments =>
  [
    grantId,
    scope.withdrawUnshielded,
    scope.withdrawShielded,
    scope.withdrawShieldedToContract,
    scope.read,
    scope.object.color,
    BigInt(scope.object.recipientKind),
    scope.object.recipient,
    scope.object.maxCoinValue,
    scope.rpIdHash,
    scope.perCallCap,
    scope.cap,
    scope.expiresAt,
    scope.readPkHash,
    scope.windowLen,
    scope.windowCap,
    callerArgument(scope.caller),
    scope.salt,
  ] as const;

// What the owner's client returns with an issued grant (section 9.6).
export type Issued = { readonly clientId: string; readonly slot: number; readonly scope: GrantScope };

// The openings every grant twin takes after the key (section 6.1). `spent` is
// the cumulative value released, which only the grantee tracks in the clear.
export type GrantOpenings = readonly [
  originHash: Bytes32,
  slot: bigint,
  scopeSalt: Bytes32,
  recipientKind: bigint,
  pinnedRecipient: Bytes32,
  maxCoinValue: bigint,
  spentPrev: bigint,
];

export const grantOpenings = ({ clientId, slot, scope }: Issued, spent: bigint): GrantOpenings => [
  originHash(clientId),
  BigInt(slot),
  scope.salt,
  BigInt(scope.object.recipientKind),
  scope.object.recipient,
  scope.object.maxCoinValue,
  spent,
];

const isZero = (bytes: Bytes32): boolean => bytes.every((byte) => byte === 0);

// Section 5.1's issue rules in the order listed there, as the owner's client
// checks them before any transaction: the refusal the contract would give, or
// undefined when the scope is issuable.
export const issueRuleRefusal = (scope: GrantScope): string | undefined => {
  const spends = scope.withdrawUnshielded || scope.withdrawShielded || scope.withdrawShieldedToContract;
  if (!spends && !scope.read) return 'empty scope';
  if ((scope.withdrawShielded || scope.withdrawShieldedToContract) && !scope.read) return 'shielded scope without read';
  if (scope.perCallCap > scope.cap) return 'per-call cap above cap';
  if (spends && !(scope.cap > 0n && scope.object.maxCoinValue >= scope.perCallCap)) return 'spend scope without a usable cap';
  if (scope.read && isZero(scope.readPkHash)) return 'read scope without read_pk_hash';
  if (scope.windowLen !== 0n || scope.windowCap !== 0n) return 'rate windows are reserved';
  const hasObject = !isZero(scope.object.color) || scope.object.recipientKind !== 0 || !isZero(scope.object.recipient)
    || scope.object.maxCoinValue !== 0n || scope.perCallCap !== 0n || scope.cap !== 0n;
  if (!spends && hasObject) return 'read-only scope with an object';
  if (!spends && scope.caller !== undefined) return 'read-only scope with a caller';
  return undefined;
};
