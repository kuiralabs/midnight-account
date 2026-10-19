// The agent spends under its grant on chain (grants draft section 6.4), from
// its own wallet and with only the viewing capability the owner sealed to it:
// 1. open the capability, check it is the current enc_key, walk the inbox;
// 2. pay the merchant 300,000 from one coin the scope admits, and check the
//    ledger created the merchant's coin and the account's change;
// 3. try 300,000 more: over the 500,000 cap, so no proof can exist;
// 4. pay the remaining 200,000, which reaches the cap exactly.
//
//   node scripts/agentSpend.ts [slot] [--mailbox-only]

import { hexOf } from '@kuiralabs/midnight-account';
import { type AgentSession } from '../src/agent.ts';
import { type DiscoveredCoin, contractCoinCommitment, sentCoinOf, transactionOutputs, userCoinCommitment } from '../src/coins.ts';
import type { ShieldedAddress } from '../src/addresses.ts';
import { timed } from '../app/timed.ts';
import { MERCHANT_SEED } from '../app/localnet.ts';
import { openAgent, shieldedAddressOf } from '../app/seedWallets.ts';
import { AccountRefusalError } from '../src/errors.ts';

const MAILBOX_ONLY = '--mailbox-only';
const [slotArgument = '0', ...others] = process.argv.slice(2).filter((argument) => argument !== MAILBOX_ONLY);
const slot = Number(slotArgument);
if (!Number.isInteger(slot) || others.length > 0) throw new Error(`usage: node ${process.argv[1]} [slot] [${MAILBOX_ONLY}]`);
// The merchant's full shielded address, which the agent knows: the grant pins
// only its coin key.
const merchant: ShieldedAddress = shieldedAddressOf(MERCHANT_SEED);

// The largest unspent coin of the scope's color the scope admits.
const admissibleCoin = async (agent: AgentSession): Promise<DiscoveredCoin> => {
  const { color, maxCoinValue } = agent.scope.object;
  const candidates = (await agent.readCoins()).filter((coin) => !coin.isSpent && hexOf(coin.color) === hexOf(color) && coin.value <= maxCoinValue);
  if (candidates.length === 0) throw new Error('the account holds no coin this grant may spend');
  return candidates.reduce((largest, coin) => (coin.value > largest.value ? coin : largest));
};

const pay = async (agent: AgentSession, amount: bigint): Promise<void> => {
  const coin = await admissibleCoin(agent);
  console.log(`paying ${amount} from the coin at mt_index ${coin.mtIndex} (value ${coin.value})`);
  const { result, change } = await timed(`withdraw_shielded_with_grant (${agent.grantee.arm})`, () => agent.spendShielded(coin, merchant, amount));
  console.log(`  tx ${result.public.txHash}, block ${result.public.blockHeight}; spent under the grant: ${agent.spent()}`);

  const outputs = await transactionOutputs(agent.context.network, result.public.txHash);
  const paid = outputs.get(userCoinCommitment(sentCoinOf(coin, amount), merchant.coinPublicKey));
  if (paid === undefined || paid.contract !== undefined) throw new Error('the ledger created no coin of this value for the merchant');
  console.log(`  the merchant's coin of ${amount} is at mt_index ${paid.mtIndex}`);
  if (change !== undefined) {
    const kept = outputs.get(contractCoinCommitment(change, agent.self));
    if (kept === undefined || kept.contract !== agent.address) throw new Error('the ledger kept no change for the account');
    const found = (await agent.readCoins()).find((candidate) => hexOf(candidate.nonce) === hexOf(change.nonce));
    if (found === undefined || found.isSpent) throw new Error('the change entry the agent sealed does not walk to the change');
    console.log(`  the account's change of ${change.value} is at mt_index ${kept.mtIndex}, found by the walk at inbox[${found.inboxIndex}]`);
  }
};

const agent = await openAgent(slot, { mailboxOnly: process.argv.includes(MAILBOX_ONLY) });
try {
  const { perCallCap, cap } = agent.scope;
  const { recipientKind, recipient } = agent.scope.object;
  if (recipientKind !== 0 && hexOf(recipient) !== hexOf(merchant.coinPublicKey)) throw new Error('the grant pins another recipient');
  console.log(`grant ${hexOf(agent.grantId)} at slot ${slot}: per-call cap ${perCallCap}, cap ${cap}, spent so far ${agent.spent()}`);

  await pay(agent, 300_000n);

  const overCap = 300_000n;
  try {
    await agent.spendShielded(await admissibleCoin(agent), merchant, overCap);
    throw new Error(`a payment of ${overCap} over the cap was accepted`);
  } catch (error) {
    if (!(error instanceof AccountRefusalError) || error.assertion !== 'over the cap') throw error;
    console.log(`refused before any proof: ${overCap} more would take the grant to ${agent.spent() + overCap}, over its cap of ${cap}`);
  }

  await pay(agent, cap - agent.spent());
  const record = (await agent.readLedger()).grants.lookup(agent.grantId);
  console.log(`grant record: nonce ${record.nonce}, active ${record.active}; the agent has spent ${agent.spent()} of ${cap}`);
} finally {
  await agent.close();
}
