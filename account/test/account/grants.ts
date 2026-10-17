// The scopes the grant tests issue (grants draft section 4.2). The client
// side of issuance is the library's (src/grants/issuance.ts).

import { randomBytes } from 'node:crypto';
import type { Bytes32, GrantScope } from '../../src/index.ts';
import { COLOR } from './fixtures.ts';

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
