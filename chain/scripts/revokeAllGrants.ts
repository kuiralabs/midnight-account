// The owner revokes every grant at once (grants draft section 7.2): the
// generation advances and the grants map is cleared. Then it rotates enc_key
// (section 8 item 6); no read grant survives to be re-sealed.
//
//   node scripts/revokeAllGrants.ts

import { revokeEveryGrant } from '../src/issuance.ts';
import { openSession } from '../src/seedWallets.ts';

const session = await openSession();
try {
  const before = await session.readLedger();
  console.log(`before: ${before.grants.size()} grant record(s), generation ${before.grant_generation}`);
  await revokeEveryGrant(session);
  const after = await session.readLedger();
  console.log(`after: ${after.grants.size()} grant record(s), generation ${after.grant_generation}`);
} finally {
  await session.close();
}
