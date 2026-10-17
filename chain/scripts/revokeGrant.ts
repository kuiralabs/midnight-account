// The owner revokes a read grant (grants draft section 7.1), then rotates
// enc_key and re-seals to the remaining delegates (section 8 item 6). The
// grant is named by id, or by a slot that holds exactly one.
//
//   node scripts/revokeGrant.ts <grant id | slot>

import { hexOf } from '@kuiralabs/midnight-account';
import { revokeReadGrant } from '../src/issuance.ts';
import { openSession } from '../src/seedWallets.ts';

const target = process.argv[2];
if (target === undefined) throw new Error('usage: node scripts/revokeGrant.ts <grant id | slot>');
const session = await openSession();
try {
  const grantId = await revokeReadGrant(session, target);
  const record = (await session.readLedger()).grants.lookup(grantId);
  console.log(`grant ${hexOf(grantId)}: active ${record.active}, nonce ${record.nonce}`);
} finally {
  await session.close();
}
