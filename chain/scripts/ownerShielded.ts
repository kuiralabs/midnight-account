// The owner's shielded cycle on chain (MIP-0012 sections 6.3 and 6.5), under
// the boot device's JubJub signature:
// 1. rediscover the coin store by the inbox walk;
// 2. withdraw part of the held Night to the genesis wallet's shielded key;
// 3. seal the returned change and backfill it into the inbox (INV-4);
// 4. walk again, and check that the ledger has the old coin spent and the
//    change held at the index the walk reports.

import type { HeldCoin } from '@kuiralabs/midnight-account';
import { fromHex, hexOf } from '@kuiralabs/midnight-account';
import { changeCoinOf } from '../src/coins.ts';
import { timed } from '../app/timed.ts';
import { openSession } from '../app/seedWallets.ts';
import { NIGHT } from '../src/account.ts';

const WITHDRAWAL = 500_000n;

const session = await openSession();
try {
  const { device } = session;
  const before = (await session.refreshCoins()).filter((coin) => !coin.isSpent && hexOf(coin.color) === hexOf(NIGHT) && coin.value > WITHDRAWAL);
  if (before.length === 0) throw new Error(`the account holds no shielded Night coin above ${WITHDRAWAL}: run scripts/depositShielded.ts first`);
  const held = before.reduce((largest, coin) => (coin.value > largest.value ? coin : largest));
  console.log(`held: inbox[${held.inboxIndex}] mt_index ${held.mtIndex} value ${held.value}; device use counter ${device.useCounter}`);

  const recipient = fromHex(session.wallet.getCoinPublicKey(), 32);
  const coin: HeldCoin = { nonce: held.nonce, color: held.color, value: held.value, mtIndex: held.mtIndex };
  const expected = changeCoinOf(coin, WITHDRAWAL);
  if (expected === undefined) throw new Error('the withdrawal would leave no change');
  session.expectChange(expected);
  const withdrawn = await timed(`withdraw_shielded (${device.arm})`, () => session.calls.withdrawShielded(recipient, WITHDRAWAL, coin));
  const change = withdrawn.private.result;
  if (!change.is_some || hexOf(change.value.nonce) !== hexOf(expected.nonce)) throw new Error('the withdrawal returned another change than predicted');
  console.log(`  tx ${withdrawn.public.txHash}, block ${withdrawn.public.blockHeight}; change ${change.value.value}`);

  const backfilled = await timed(`append_inbox (${device.arm}) for the change`, () => session.settleChanges());
  if (backfilled !== 1) throw new Error('the change was not backfilled');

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
