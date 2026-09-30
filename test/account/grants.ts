// Grants as an owner's client builds them: a grantee key at an origin and
// slot gives the `grant_id` (grants draft section 4.3), and a plaintext scope
// (section 4.2) gives both the `issue_grant` arguments and the scope digest
// the device signs.

import { randomBytes } from 'node:crypto';
import {
  type Bytes32,
  type DeviceCall,
  type GrantKey,
  type GrantScope,
  grantIdPreimage,
  originHash,
  scopeDigestPreimage,
  sha256,
} from '../../src/index.ts';
import { COLOR } from './fixtures.ts';

export const grantIdFor = (self: Bytes32, key: GrantKey, clientId: string, slot = 0): Bytes32 =>
  sha256(grantIdPreimage(self, key, originHash(clientId), slot));

const freshSalt = (): Bytes32 => new Uint8Array(randomBytes(32));
const ZERO = new Uint8Array(32);
const READ_PK_HASH = new Uint8Array(32).fill(0x99);

// An unshielded spend of COLOR to any recipient, capped at 450 in total and
// 100 per call, never expiring; each issuance draws a fresh salt.
export const spendScope = (overrides: Partial<GrantScope> = {}): GrantScope => ({
  salt: freshSalt(),
  withdrawUnshielded: true,
  withdrawShielded: false,
  withdrawShieldedToContract: false,
  read: false,
  object: { color: COLOR, recipientKind: 0, recipient: ZERO, maxCoinValue: 100n },
  perCallCap: 100n,
  cap: 450n,
  expiresAt: 0n,
  rpIdHash: ZERO,
  readPkHash: ZERO,
  windowLen: 0n,
  windowCap: 0n,
  ...overrides,
});

// Issue rule 7: a record with no operation flag carries an all-zero object.
export const readOnlyScope = (): GrantScope => ({
  ...spendScope(),
  withdrawUnshielded: false,
  read: true,
  object: { color: ZERO, recipientKind: 0, recipient: ZERO, maxCoinValue: 0n },
  perCallCap: 0n,
  cap: 0n,
  readPkHash: READ_PK_HASH,
});

export const issueCall = (grantId: Bytes32, scope: GrantScope): DeviceCall => ({
  circuit: 'issue_grant',
  grantId,
  scopeDigest: sha256(scopeDigestPreimage(scope)),
});

// The plaintext scope as `issue_grant_with_<a>` takes it, in section 4.2's
// order, after the grant_id: four flags, color, recipient_kind, recipient,
// max_coin_value, rp_id_hash, per_call_cap, cap, expires_at, read_pk_hash,
// window_len, window_cap, scope_salt.
export type IssueArguments = readonly [
  Bytes32, boolean, boolean, boolean, boolean, Bytes32, bigint, Bytes32, bigint, Bytes32, bigint, bigint, bigint, Bytes32, bigint, bigint, Bytes32,
];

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
    scope.salt,
  ] as const;
