// The owner on chain: activates the boot device, deposits Night into the
// account, and withdraws part of it back to the genesis wallet under a device
// signature, each a proven transaction on the localnet.

import type { DeviceCall } from '../../src/index.ts';
import { openSession } from '../src/session.ts';
import { timed } from '../src/connect.ts';
import { toJubjubPoint } from '../src/device.ts';

// Night, the native unshielded token, is the all-zero color.
const NIGHT = new Uint8Array(32);
const DEPOSIT = 1_000_000n;
const WITHDRAWAL = 400_000n;

const session = await openSession();
try {
  const { account, device } = session;
  if ((await session.readLedger()).device_count === 0n) {
    await timed('activate_initial_device_with_jubjub', () => account.callTx.activate_initial_device_with_jubjub(toJubjubPoint(device.pk), session.bootSalt));
  }
  await timed('deposit_unshielded', () => account.callTx.deposit_unshielded(NIGHT, DEPOSIT));
  let state = await session.readLedger();
  console.log(`mirror after deposit: ${state.unshielded_balances.lookup(NIGHT)}; auth_nonce ${state.auth_nonce}; round ${state.round}`);

  const recipient = { bytes: new Uint8Array((await session.wallet.wallet.unshielded.getAddress()).data) };
  const call: DeviceCall = { circuit: 'withdraw_unshielded', color: NIGHT, amount: WITHDRAWAL, recipient: recipient.bytes };
  await timed('withdraw_unshielded_with_jubjub', () =>
    session.asDevice(call, (auth) => account.callTx.withdraw_unshielded_with_jubjub(NIGHT, WITHDRAWAL, recipient, ...auth)),
  );
  state = await session.readLedger();
  console.log(`mirror after withdrawal: ${state.unshielded_balances.lookup(NIGHT)}; auth_nonce ${state.auth_nonce}; round ${state.round}`);
} finally {
  await session.close();
}
