// The owner issues the agent's request (grants draft sections 5.1, 8 and
// 9.6): a shielded spend of Night to the payee the agent named, a merchant's
// coin key or a contract, pinned as the grant's recipient, capped at
// 300,000 a call and 500,000 in all, from coins of at most 2,000,000, with
// the viewing capability the shielded twin needs. Before issuing, the owner
// rotates enc_key and re-encrypts its holdings (rotate before share).
//
//   node scripts/issueGrant.ts [seconds until the grant expires]

import { randomBytes } from 'node:crypto';
import { hexOf } from '../../src/index.ts';
import { readGrantRequest } from '../src/agent.ts';
import { type ScopeTerms, issueReadGrant } from '../src/issuance.ts';
import { openSession } from '../src/session.ts';

const NIGHT = new Uint8Array(32);
const NONE = new Uint8Array(32);
// Section 4.2's recipient kind for a contract address; the other payee the
// request can name is a shielded coin public key.
const CONTRACT_ADDRESS = 3;
const DAY_SECONDS = 24 * 60 * 60;

const expiresIn = Number(process.argv[2] ?? DAY_SECONDS);
const request = readGrantRequest();
const expiresAt = BigInt(Math.floor(Date.now() / 1000) + expiresIn);
const terms: ScopeTerms = {
  withdrawUnshielded: false,
  withdrawShielded: request.payToKind !== CONTRACT_ADDRESS,
  withdrawShieldedToContract: request.payToKind === CONTRACT_ADDRESS,
  read: true,
  object: { color: NIGHT, recipientKind: request.payToKind, recipient: request.payTo, maxCoinValue: 2_000_000n },
  perCallCap: 300_000n,
  cap: 500_000n,
  // Seconds since the Unix epoch, as the block time Compact compares it to.
  expiresAt,
  rpIdHash: NONE,
  windowLen: 0n,
  windowCap: 0n,
};

const session = await openSession();
try {
  const response = await issueReadGrant(session, request, terms, new Uint8Array(randomBytes(32)));
  const record = (await session.readLedger()).grants.lookup(response.grantId);
  console.log(`grant ${hexOf(response.grantId)} at slot ${response.slot}: active ${record.active}, issued_at ${record.issued_at}, expires_at ${record.scope.expires_at} (${new Date(Number(expiresAt) * 1000).toISOString()})`);
} finally {
  await session.close();
}
