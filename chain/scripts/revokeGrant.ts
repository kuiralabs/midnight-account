// The owner revokes a read grant (grants draft section 7.1), then rotates
// enc_key and re-seals to the remaining delegates (section 8 item 6). The
// grant is named by id, or by a slot that holds exactly one.
//
//   node scripts/revokeGrant.ts <grant id | slot>

import { hexOf } from '@kuiralabs/midnight-account';
import { revokeReadGrant } from '../src/issuance.ts';
import { openSession } from '../app/seedWallets.ts';

const target = process.argv[2];
if (target === undefined) throw new Error('usage: node scripts/revokeGrant.ts <grant id | slot>');
const session = await openSession();
try {
  const { revoked, alreadyRevoked } = await revokeReadGrant(session, target);
  const state = await session.readLedger();
  for (const grantId of revoked) {
    const record = state.grants.lookup(grantId);
    console.log(`grant ${hexOf(grantId)}: active ${record.active}, nonce ${record.nonce}`);
  }
  for (const grantId of alreadyRevoked) console.log(`grant ${grantId}: already revoked`);
} finally {
  await session.close();
}
