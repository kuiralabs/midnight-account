// The agent pays a contract under a grant pinned to it (recipient kind 3), in
// one composed transaction: the account's
// `withdraw_shielded_to_contract_with_grant_*` with the payee's
// `deposit_shielded` claim of the coin it sends (grants draft section 6.5).
//
//   node scripts/agentPayContract.ts <slot> <payee contract address>

import { fromHex, hexOf } from '@kuiralabs/midnight-account';
import { contractCoinCommitment, transactionOutputs } from '../src/coins.ts';
import { timed } from '../app/timed.ts';
import { openAgent } from '../app/seedWallets.ts';

const AMOUNT = 250_000n;

const [slotArgument, payee] = process.argv.slice(2);
const slot = Number(slotArgument);
if (!Number.isInteger(slot) || payee === undefined) throw new Error('usage: node scripts/agentPayContract.ts <slot> <payee contract address>');

const agent = await openAgent(slot);
try {
  const { object } = agent.scope;
  if (object.recipientKind !== 3 || hexOf(object.recipient) !== payee) throw new Error('this grant does not pin that contract');
  const candidates = (await agent.readCoins()).filter(
    (candidate) => !candidate.isSpent && hexOf(candidate.color) === hexOf(object.color) && candidate.value <= object.maxCoinValue,
  );
  if (candidates.length === 0) throw new Error('the account holds no coin this grant may spend');
  const coin = candidates.reduce((largest, candidate) => (candidate.value > largest.value ? candidate : largest));
  console.log(`paying ${AMOUNT} to contract ${payee} under the ${agent.grantee.arm} grant at slot ${slot}, from the coin at mt_index ${coin.mtIndex} (value ${coin.value})`);

  const { finalized, sent, change } = await timed(`composed withdraw_shielded_to_contract_with_grant (${agent.grantee.arm}) + deposit_shielded`, () =>
    agent.payContract(coin, payee, AMOUNT),
  );
  console.log(`  tx ${finalized.txHash}, block ${finalized.blockHeight}; spent under the grant: ${agent.spent()}`);
  const outputs = await transactionOutputs(agent.context.network, finalized.txHash);
  const received = outputs.get(contractCoinCommitment(sent, fromHex(payee, 32)));
  if (received === undefined || received.contract !== payee) throw new Error('the ledger created no coin for the payee');
  console.log(`  the payee's coin of ${AMOUNT} is at mt_index ${received.mtIndex}`);
  if (change !== undefined) {
    const found = (await agent.readCoins()).find((candidate) => hexOf(candidate.nonce) === hexOf(change.nonce));
    if (found === undefined || found.isSpent) throw new Error('the change entry the agent sealed does not walk to the change');
    console.log(`  the account's change of ${change.value} is at mt_index ${found.mtIndex}, found by the walk at inbox[${found.inboxIndex}]`);
  }
  const record = (await agent.readLedger()).grants.lookup(agent.grantId);
  console.log(`grant record: nonce ${record.nonce}; spent ${agent.spent()} of ${agent.scope.cap}`);
} finally {
  await agent.close();
}
