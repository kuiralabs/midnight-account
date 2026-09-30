// The owner's shielded cycle on chain (MIP-0012 sections 6.3 and 6.5), under
// the boot device's JubJub signature:
// 1. rediscover the coin store by the inbox walk;
// 2. withdraw part of the held Night to the genesis wallet's shielded key;
// 3. seal the returned change and backfill it into the inbox (INV-4);
// 4. walk again, and check that the ledger has the old coin spent and the
//    change held at the index the walk reports.

import type { AccountCall, HeldCoin } from '../../src/index.ts';
import { fromHex, hexOf, sealInboxEntry } from '../../src/index.ts';
import { timed } from '../src/connect.ts';
import { openSession } from '../src/session.ts';

const NIGHT = new Uint8Array(32);
const WITHDRAWAL = 500_000n;

const session = await openSession();
try {
  const { account, device } = session;
  const before = (await session.refreshCoins()).filter((coin) => !coin.isSpent && hexOf(coin.color) === hexOf(NIGHT));
  if (before.length === 0) throw new Error('the account holds no shielded Night: run scripts/depositShielded.ts first');
  const held = before.reduce((largest, coin) => (coin.value > largest.value ? coin : largest));
  console.log(`held: inbox[${held.inboxIndex}] mt_index ${held.mtIndex} value ${held.value}; device use counter ${device.useCounter}`);

  const recipient = { bytes: fromHex(session.wallet.getCoinPublicKey(), 32) };
  const coin: HeldCoin = { nonce: held.nonce, color: held.color, value: held.value, mtIndex: held.mtIndex };
  const withdrawal: AccountCall = { circuit: 'withdraw_shielded', recipient: recipient.bytes, color: NIGHT, amount: WITHDRAWAL, coin };
  const withdrawn = await timed('withdraw_shielded_with_jubjub', () =>
    session.asDevice(withdrawal, (auth) => account.callTx.withdraw_shielded_with_jubjub(recipient, NIGHT, WITHDRAWAL, ...auth)),
  );
  const change = withdrawn.private.result;
  if (!change.is_some) throw new Error('the withdrawal left no change');
  console.log(`  tx ${withdrawn.public.txHash}, block ${withdrawn.public.blockHeight}; change ${change.value.value}`);

  const entry = sealInboxEntry((await session.readLedger()).enc_key, change.value);
  const backfill: AccountCall = { circuit: 'append_inbox', entry };
  const appended = await timed('append_inbox_with_jubjub', () =>
    session.asDevice(backfill, (auth) => account.callTx.append_inbox_with_jubjub(entry, ...auth)),
  );
  console.log(`  tx ${appended.public.txHash}, block ${appended.public.blockHeight}`);

  const after = await session.refreshCoins();
  for (const found of after) {
    console.log(`  inbox[${found.inboxIndex}] mt_index ${found.mtIndex} value ${found.value}${found.isSpent ? ' (spent)' : ''}`);
  }
  const spent = after.find((found) => found.inboxIndex === held.inboxIndex);
  const kept = after.find((found) => hexOf(found.nonce) === hexOf(change.value.nonce));
  if (spent === undefined || !spent.isSpent) throw new Error('the ledger does not have the withdrawn coin spent');
  if (kept === undefined || kept.isSpent || kept.value !== held.value - WITHDRAWAL) throw new Error('the walk does not hold the change');
  const state = await session.readLedger();
  console.log(`owner cycle complete: change at mt_index ${kept.mtIndex}; auth_nonce ${state.auth_nonce}; inbox_count ${state.inbox_count}`);
} finally {
  await session.close();
}
