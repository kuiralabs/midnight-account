// What the agent sees of its grant at a slot, through the viewing capability
// alone: the capability's liveness, the record, its running spend, and the
// coins the inbox walk finds.
//
//   node scripts/agentStatus.ts [slot]

import { hexOf } from '../../src/index.ts';
import { openAgent } from '../src/agent.ts';

const slot = Number(process.argv[2] ?? '0');
const agent = await openAgent(slot);
try {
  const record = (await agent.readLedger()).grants.lookup(agent.grantId);
  const expires = agent.scope.expiresAt === 0n ? 'never' : new Date(Number(agent.scope.expiresAt) * 1000).toISOString();
  console.log(`grant ${hexOf(agent.grantId)} at slot ${slot}: the view opens to the current enc_key; active ${record.active}, nonce ${record.nonce}, expires ${expires}`);
  console.log(`spent ${agent.spent()} of ${agent.scope.cap}`);
  for (const coin of await agent.readCoins()) {
    console.log(`  inbox[${coin.inboxIndex}] mt_index ${coin.mtIndex} value ${coin.value}${coin.isSpent ? ' (spent)' : ''}`);
  }
} finally {
  await agent.close();
}
