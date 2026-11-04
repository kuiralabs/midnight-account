// A shielded deposit (MIP-0012 section 6.2), which anyone may make: a fresh
// coin claimed by the account, with its InboxEntry sealed to the account's
// enc_key as read from chain.

import { type SealedCoin, bytes32, randomBytes, sealInboxEntry } from '@kuiralabs/midnight-account';
import { NIGHT } from './account.ts';
import type { Connection } from './connect.ts';
import { classifying } from './errors.ts';

// `color` is the token's: NIGHT unless named. The account takes a coin of any
// token; a grant then spends the token its scope names.
export const depositShielded = async (connection: Connection, value: bigint, color: Uint8Array = NIGHT) => {
  const coin: SealedCoin = { nonce: randomBytes(32), color: bytes32(color, 'color'), value };
  const entry = sealInboxEntry((await connection.readLedger()).enc_key, coin);
  const result = await classifying(() => connection.account.callTx.deposit_shielded(coin, entry));
  return { coin, result };
};
