// The owner issues the agent's request (grants draft sections 5.1, 8 and
// 9.6): a shielded spend of Night to the payee the agent named, a merchant's
// coin key or a contract, pinned as the grant's recipient, capped at
// 300,000 a call and 500,000 in all, from coins of at most 2,000,000, with
// the viewing capability the shielded twin needs. Before issuing, the owner
// rotates enc_key and re-encrypts its holdings (rotate before share).
//
//   node scripts/issueGrant.ts [seconds until the grant expires]

import { randomBytes } from 'node:crypto';
import { hexOf } from '@kuiralabs/midnight-account';
import { readGrantRequest } from '../app/benchAgent.ts';
import { DEFAULT_LIMITS } from '../app/limits.ts';
import { openSession } from '../app/seedWallets.ts';
import { issueReadGrant, termsFor } from '../src/issuance.ts';

const expiresInSeconds = Number(process.argv[2] ?? DEFAULT_LIMITS.expiresInSeconds);
const request = readGrantRequest();

const session = await openSession();
try {
  const terms = termsFor(request, { ...DEFAULT_LIMITS, expiresInSeconds }, session.context.clock());
  const response = await issueReadGrant(session, request, terms, new Uint8Array(randomBytes(32)));
  const record = (await session.readLedger()).grants.lookup(response.grantId);
  console.log(`grant ${hexOf(response.grantId)} at slot ${response.slot}: active ${record.active}, issued_at ${record.issued_at}, expires_at ${record.scope.expires_at} (${new Date(Number(response.scope.expiresAt) * 1000).toISOString()})${response.resumed ? ', issued by an earlier run that was interrupted' : ''}`);
} finally {
  await session.close();
}
