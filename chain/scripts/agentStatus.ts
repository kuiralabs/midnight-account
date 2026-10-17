// What the agent sees of its grant at a slot, through the viewing capability
// alone: where it learned the grant, the record, its running spend, and the
// coins the inbox walk finds. `--mailbox-only` ignores the response file.
//
//   node scripts/agentStatus.ts [slot] [--mailbox-only]

import { hexOf } from '@kuiralabs/midnight-account';
import { openAgent } from '../src/seedWallets.ts';

const MAILBOX_ONLY = '--mailbox-only';
const [slotArgument = '0', ...others] = process.argv.slice(2).filter((argument) => argument !== MAILBOX_ONLY);
const slot = Number(slotArgument);
if (!Number.isInteger(slot) || others.length > 0) throw new Error(`usage: node ${process.argv[1]} [slot] [${MAILBOX_ONLY}]`);
const agent = await openAgent(slot, { mailboxOnly: process.argv.includes(MAILBOX_ONLY) });
try {
  const record = (await agent.readLedger()).grants.lookup(agent.grantId);
  const expires = agent.scope.expiresAt === 0n ? 'never' : new Date(Number(agent.scope.expiresAt) * 1000).toISOString();
  console.log(`grant ${hexOf(agent.grantId)} at slot ${slot}: learned from the ${agent.source()}, current enc_key; active ${record.active}, nonce ${record.nonce}, expires ${expires}`);
  console.log(`spent ${agent.spent()} of ${agent.scope.cap}`);
  for (const coin of await agent.readCoins()) {
    console.log(`  inbox[${coin.inboxIndex}] mt_index ${coin.mtIndex} value ${coin.value}${coin.isSpent ? ' (spent)' : ''}`);
  }
} finally {
  await agent.close();
}
