// The agent asks the owner for a grant (grants draft section 9): its vault is
// created on first use, and the request names its JubJub grantee key, its
// X25519 read key, its origin, the slot, and the merchant it will pay.
//
//   node scripts/agentRequest.ts <account address> [slot]

import { hexOf } from '../../src/index.ts';
import { requestGrant, writeGrantRequest } from '../src/agent.ts';
import { shieldedAddressOf } from '../src/connect.ts';
import { MERCHANT_SEED } from '../src/localnet.ts';

const AGENT_CLIENT_ID = 'mais:bench-agent';

const [account, slotArgument = '0'] = process.argv.slice(2);
if (account === undefined) throw new Error('usage: node scripts/agentRequest.ts <account address> [slot]');
const request = requestGrant(account, AGENT_CLIENT_ID, Number(slotArgument), shieldedAddressOf(MERCHANT_SEED).coinPublicKey);
writeGrantRequest(request);
console.log(`grant request for slot ${request.slot} as ${request.clientId}: read_pk ${hexOf(request.readPk)}, paying ${hexOf(request.payTo)}`);
