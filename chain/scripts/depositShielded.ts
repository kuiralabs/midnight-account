// A third party's shielded deposit (MIP-0012 section 6.2): a fresh coin of
// shielded Night claimed by the account, with its InboxEntry sealed to the
// account's enc_key as read from chain. Records the coin for the spend that
// follows.

import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { hexOf, sealInboxEntry } from '../../src/index.ts';
import { openSession } from '../src/session.ts';

const NIGHT = new Uint8Array(32);
const VALUE = 2_000_000n;

const session = await openSession();
try {
  const { account } = session;
  const encKey = (await session.readLedger()).enc_key;
  const coin = { nonce: new Uint8Array(randomBytes(32)), color: NIGHT, value: VALUE };
  const entry = sealInboxEntry(encKey, coin);
  const startedAt = Date.now();
  const result = await account.callTx.deposit_shielded(coin, entry);
  console.log(`deposit_shielded: ${((Date.now() - startedAt) / 1000).toFixed(1)} s, tx ${result.public.txHash}, block ${result.public.blockHeight}`);
  const state = await session.readLedger();
  console.log(`inbox_count ${state.inbox_count}; round ${state.round}; auth_nonce ${state.auth_nonce}`);
  writeFileSync(new URL('../.state/deposit.json', import.meta.url), JSON.stringify({ txHash: result.public.txHash, nonce: hexOf(coin.nonce), value: String(VALUE) }, null, 2));
} finally {
  await session.close();
}
