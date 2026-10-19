// The owner pays another contract from its shielded holdings, in one composed
// transaction (MIP-0012 section 6.3): its own
// `withdraw_shielded_to_contract` with the payee's `deposit_shielded` claim of
// the coin it sends. The payee here is another account. Afterwards the change
// is backfilled into the payer's inbox (INV-4).
//
//   node scripts/ownerPayContract.ts <payee contract address>

import { type HeldCoin, fromHex, hexOf } from '@kuiralabs/midnight-account';
import { changeCoinOf, contractCoinCommitment, sentCoinOf, transactionOutputs } from '../src/coins.ts';
import { payeeProviders, submitComposed, withClaim } from '../src/compose.ts';
import { SucceedEntirely } from '@midnight-ntwrk/midnight-js-types';
import { timed } from '../app/timed.ts';
import { PAYEE_LOCATION } from '../app/profile.ts';
import { openSession } from '../app/seedWallets.ts';
import { NIGHT } from '../src/account.ts';

const AMOUNT = 250_000n;

const payee = process.argv[2];
if (payee === undefined) throw new Error('usage: node scripts/ownerPayContract.ts <payee contract address>');
const payeeAddress = fromHex(payee, 32);

const session = await openSession();
try {
  const held = (await session.refreshCoins()).filter((coin) => !coin.isSpent && hexOf(coin.color) === hexOf(NIGHT) && coin.value > AMOUNT);
  if (held.length === 0) throw new Error('the account holds no shielded Night to pay from');
  const found = held.reduce((largest, coin) => (coin.value > largest.value ? coin : largest));
  const coin: HeldCoin = { nonce: found.nonce, color: found.color, value: found.value, mtIndex: found.mtIndex };
  console.log(`paying ${AMOUNT} to contract ${payee} from the coin at mt_index ${coin.mtIndex} (value ${coin.value})`);

  const change = changeCoinOf(coin, AMOUNT);
  if (change !== undefined) session.expectChange(change);
  const send = await session.calls.unprovenWithdrawShieldedToContract(payeeAddress, AMOUNT, coin);
  const sent = sentCoinOf(coin, AMOUNT);
  const composed = await withClaim(await payeeProviders(session.context, session.wallet, payee, PAYEE_LOCATION), payee, sent, send);
  const finalized = await timed(`composed ${send.circuitId} + deposit_shielded`, () => submitComposed(session.providers, composed)).finally(send.landed);
  if (finalized.status !== SucceedEntirely) throw new Error(`the composed payment did not succeed entirely: ${finalized.status}`);
  console.log(`  tx ${finalized.txHash}, block ${finalized.blockHeight}, status ${finalized.status}`);

  const outputs = await transactionOutputs(session.context.network, finalized.txHash);
  const received = outputs.get(contractCoinCommitment(sent, payeeAddress));
  if (received === undefined || received.contract !== payee) throw new Error('the ledger created no coin for the payee');
  console.log(`  the payee's coin of ${AMOUNT} is at mt_index ${received.mtIndex}`);
  if (change !== undefined) {
    const kept = outputs.get(contractCoinCommitment(change, session.self));
    if (kept === undefined) throw new Error('the ledger kept no change for the payer');
    console.log(`  the payer's change of ${change.value} is at mt_index ${kept.mtIndex}`);
    const backfilled = await timed(`append_inbox (${session.device.arm}) for the change`, () => session.settleChanges());
    if (backfilled !== 1) throw new Error('the change was not backfilled');
  }
} finally {
  await session.close();
}
