// The limits the repository's owner grants an agent unless told otherwise:
// Night, 0.3 per payment, 0.5 in all, coins of up to 2, for a day. They are
// the owner's policy, not the account's: the SDK takes whatever limits it is
// given.

import type { Bytes32 } from '@kuiralabs/midnight-account';
import type { GrantLimits } from '../src/issuance.ts';

const NIGHT: Bytes32 = new Uint8Array(32);
const DAY_SECONDS = 24 * 60 * 60;

export const DEFAULT_LIMITS: GrantLimits = { color: NIGHT, perCallCap: 300_000n, cap: 500_000n, maxCoinValue: 2_000_000n, expiresInSeconds: DAY_SECONDS };
