// A shielded deposit (MIP-0012 section 6.2), which anyone may make: a fresh
// coin claimed by the account, with its InboxEntry sealed to the account's
// enc_key as read from chain.

import { randomBytes } from 'node:crypto';
import { type SealedCoin, sealInboxEntry } from '@kuiralabs/midnight-account';
import type { Connection } from './connect.ts';
import { classifying } from './errors.ts';

// Night, the native token, is the all-zero color.
const NIGHT = new Uint8Array(32);

export const depositShielded = async (connection: Connection, value: bigint) => {
  const coin: SealedCoin = { nonce: new Uint8Array(randomBytes(32)), color: NIGHT, value };
  const entry = sealInboxEntry((await connection.readLedger()).enc_key, coin);
  const result = await classifying(() => connection.account.callTx.deposit_shielded(coin, entry));
  return { coin, result };
};
