// Admission expiry on the node (grants draft section 6.2 step 3): a grant
// spend is proved while the grant is live, held, then submitted. The proof
// records the block-time comparison it saw; the node evaluates it again at
// admission. Submitted after `expires_at`, it is refused and releases nothing;
// held as long but submitted before, it lands. The hold alone changes nothing.
//
//   node scripts/admissionExpiry.ts <slot> [seconds to hold]
//
// Without a hold, it holds until the chain's clock is past `expires_at`.

import { setTimeout as sleep } from 'node:timers/promises';
import { hexOf } from '@kuiralabs/midnight-account';
import { timed } from '../src/connect.ts';
import { MERCHANT_SEED } from '../src/localnet.ts';
import { openAgent, shieldedAddressOf } from '../src/seedWallets.ts';

// Past `expires_at` by more than a block, so the including block's time is
// certainly later.
const MARGIN_SECONDS = 20;
const AMOUNT = 100_000n;

const [slotArgument = '1', holdArgument] = process.argv.slice(2);
const agent = await openAgent(Number(slotArgument));
try {
  const { expiresAt, object } = agent.scope;
  const nowSeconds = (): number => Math.floor(Date.now() / 1000);
  if (expiresAt === 0n || BigInt(nowSeconds()) >= expiresAt) throw new Error('this grant must be live now and expire later');
  const coin = (await agent.readCoins()).find(
    (candidate) => !candidate.isSpent && hexOf(candidate.color) === hexOf(object.color) && candidate.value <= object.maxCoinValue,
  );
  if (coin === undefined) throw new Error('the account holds no coin this grant may spend');

  const proved = await timed('proved and balanced while live', () => agent.proveShieldedSpend(coin, shieldedAddressOf(MERCHANT_SEED), AMOUNT));
  const before = (await agent.readLedger()).grants.lookup(agent.grantId).nonce;
  const holdSeconds = holdArgument === undefined ? Number(expiresAt) + MARGIN_SECONDS - nowSeconds() : Number(holdArgument);
  const submitAt = nowSeconds() + holdSeconds;
  const isExpiredAtSubmission = submitAt >= Number(expiresAt);
  if (!isExpiredAtSubmission && submitAt > Number(expiresAt) - MARGIN_SECONDS) throw new Error('the hold ends too close to expires_at to tell the two cases apart');
  console.log(`expires_at ${expiresAt}; holding ${holdSeconds} s, to submit ${isExpiredAtSubmission ? 'after' : 'before'} it`);
  await sleep(holdSeconds * 1000);

  let isIncluded: boolean;
  try {
    const data = await timed('submitted', () => agent.submitProved(proved));
    isIncluded = true;
    console.log(`included with status ${data.status} in block ${data.blockHeight}`);
  } catch (error) {
    isIncluded = false;
    console.log(`refused at submission: ${error instanceof Error ? error.message : String(error)}`);
  }
  const after = (await agent.readLedger()).grants.lookup(agent.grantId).nonce;
  const isUnspent = (await agent.readCoins()).some((candidate) => hexOf(candidate.nonce) === hexOf(coin.nonce) && !candidate.isSpent);
  console.log(`grant nonce ${before} -> ${after}; the coin at mt_index ${coin.mtIndex} is ${isUnspent ? 'still unspent' : 'spent'}`);
  if (isExpiredAtSubmission && (isIncluded || after !== before || !isUnspent)) throw new Error('the expired grant released value');
  if (!isExpiredAtSubmission && (!isIncluded || after !== before + 1n || isUnspent)) throw new Error('the live grant was refused after the hold');
} finally {
  await agent.close();
}
