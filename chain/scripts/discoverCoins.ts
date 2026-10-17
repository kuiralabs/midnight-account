// MIP-0012 section 6.5 on chain: rebuilds the account's coin store from the
// inbox and the ledger's zswap events alone, and prints what it found.

import { hexOf } from '@kuiralabs/midnight-account';
import { openSession } from '../src/seedWallets.ts';

const session = await openSession();
try {
  const startedAt = Date.now();
  const coins = await session.refreshCoins();
  console.log(`inbox walk: ${coins.length} coin(s) in ${((Date.now() - startedAt) / 1000).toFixed(1)} s; device use counter ${session.device.useCounter}`);
  for (const coin of coins) {
    console.log(`  inbox[${coin.inboxIndex}] mt_index ${coin.mtIndex} color ${hexOf(coin.color)} value ${coin.value}${coin.isSpent ? ' (spent)' : ''}`);
  }
} finally {
  await session.close();
}
