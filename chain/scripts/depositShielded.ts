// A shielded deposit into the account (MIP-0012 section 6.2), paid from the
// owner's fee wallet, which holds shielded Night; anyone may deposit.

import { hexOf } from '@kuiralabs/midnight-account';
import { timed } from '../src/connect.ts';
import { depositShielded } from '../src/deposit.ts';
import { openSession } from '../src/seedWallets.ts';

const VALUE = 2_000_000n;

const session = await openSession();
try {
  const { coin, result } = await timed('deposit_shielded', () => depositShielded(session, VALUE));
  console.log(`  tx ${result.public.txHash}, block ${result.public.blockHeight}; coin nonce ${hexOf(coin.nonce)}`);
  const state = await session.readLedger();
  console.log(`inbox_count ${state.inbox_count}; round ${state.round}; auth_nonce ${state.auth_nonce}`);
} finally {
  await session.close();
}
