// Activates the account's boot device (MIP-0013 section 3), on whichever arm
// the account was born on. Activation needs no signature: the committed key
// and its salt open the boot commitment.
//
//   BENCH_PROFILE=k1 node scripts/activate.ts

import { timed } from '../src/connect.ts';
import { openSession } from '../src/seedWallets.ts';

const session = await openSession();
try {
  if ((await session.readLedger()).device_count > 0n) {
    console.log('the boot device is already active');
  } else {
    const activated = await timed(`activate_initial_device (${session.device.arm})`, () => session.calls.activate(session.bootSalt));
    console.log(`  tx ${activated.public.txHash}, block ${activated.public.blockHeight}`);
  }
  const state = await session.readLedger();
  console.log(`device_count ${state.device_count}; auth_nonce ${state.auth_nonce}; round ${state.round}`);
} finally {
  await session.close();
}
