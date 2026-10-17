// A grant spend is proved while the grant is live, then something lands
// before the spend is submitted. The node evaluates the proof's reads again
// at admission:
// - deposit: anyone's `deposit_shielded` advances `round`, which the spend
//   read when it was proved;
// - revoke: the owner's `revoke_grant` clears `active`. The spend is
//   submitted before the rotation that follows the revocation, and anything
//   an interrupted owner run left is finished before the spend is proved,
//   so the revocation is the only thing that has changed. The script checks
//   that enc_key is the same at submission as at proving.
// In both, the node refuses the spend and nothing is released.
//
//   node scripts/inFlight.ts <slot> <deposit | revoke>

import { hexOf } from '@kuiralabs/midnight-account';
import { type AgentSession, type ProvedSpend } from '../src/agent.ts';
import { timed } from '../src/connect.ts';
import { depositShielded } from '../src/deposit.ts';
import { finishInterrupted, revokeReadGrant } from '../src/issuance.ts';
import { MERCHANT_SEED } from '../src/localnet.ts';
import { openAgent, openSession, shieldedAddressOf } from '../src/seedWallets.ts';

const MODES = ['deposit', 'revoke'] as const;
const AMOUNT = 100_000n;
const DEPOSIT = 1_000_000n;

const [slotArgument, modeArgument] = process.argv.slice(2);
const mode = MODES.find((candidate) => candidate === modeArgument);
const slot = Number(slotArgument);
if (!Number.isInteger(slot) || mode === undefined) throw new Error(`usage: node scripts/inFlight.ts <slot> <${MODES.join(' | ')}>`);

// Submits the held spend; true if the node included it.
const submit = async (agent: AgentSession, proved: ProvedSpend): Promise<boolean> => {
  try {
    const data = await timed('submitted', () => agent.submitProved(proved));
    console.log(`  included with status ${data.status} in block ${data.blockHeight}`);
    return true;
  } catch (error) {
    console.log(`  refused at submission: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
};

// The owner first, so anything an interrupted run left, which may rotate
// enc_key and re-seal, is finished before the agent opens its view.
const owner = await openSession();
if (mode === 'revoke') await finishInterrupted(owner);
const agent = await openAgent(slot);
try {
  const { object } = agent.scope;
  const coin = (await agent.readCoins()).find(
    (candidate) => !candidate.isSpent && hexOf(candidate.color) === hexOf(object.color) && candidate.value <= object.maxCoinValue,
  );
  if (coin === undefined) throw new Error('the account holds no coin this grant may spend');
  const encKeyAtProving = hexOf((await agent.readLedger()).enc_key);
  const proved = await timed('proved and balanced while live', () => agent.proveShieldedSpend(coin, shieldedAddressOf(MERCHANT_SEED), AMOUNT));
  const nonceBefore = (await agent.readLedger()).grants.lookup(agent.grantId).nonce;

  let isIncluded = false;
  if (mode === 'deposit') {
    const { result } = await timed('a deposit lands first', () => depositShielded(owner, DEPOSIT));
    console.log(`  deposit tx ${result.public.txHash}, block ${result.public.blockHeight}`);
    isIncluded = await submit(agent, proved);
  } else {
    await revokeReadGrant(owner, hexOf(agent.grantId), async () => {
      if (hexOf((await agent.readLedger()).enc_key) !== encKeyAtProving) throw new Error('enc_key changed before the held spend was submitted');
      isIncluded = await submit(agent, proved);
    });
  }

  const record = (await agent.readLedger()).grants.lookup(agent.grantId);
  const isUnspent = (await agent.readCoins()).some((candidate) => hexOf(candidate.nonce) === hexOf(coin.nonce) && !candidate.isSpent);
  console.log(`grant nonce ${nonceBefore} -> ${record.nonce}, active ${record.active}; the coin at mt_index ${coin.mtIndex} is ${isUnspent ? 'still unspent' : 'spent'}`);
  if (isIncluded || record.nonce !== nonceBefore || !isUnspent) throw new Error(`the spend proved before the ${mode} released value`);
} finally {
  await owner.close();
  await agent.close();
}
