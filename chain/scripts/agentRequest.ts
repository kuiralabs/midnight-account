// The agent asks the owner for a grant (grants draft section 9): its vault is
// created on first use, and the request names its JubJub grantee key, its
// X25519 read key, its origin, the slot, and whom it will pay: the merchant's
// shielded coin key, or a contract when one is given.
//
//   node scripts/agentRequest.ts <account address> [slot] [v1 | k1] [payee contract]
//
// The grantee key's arm is fixed when the vault is created.

import { ARMS, fromHex, grantRequestLink, hexOf } from '@kuiralabs/midnight-account';
import { requestGrant, writeGrantRequest } from '../app/benchAgent.ts';
import { MERCHANT_SEED } from '../app/localnet.ts';
import { shieldedAddressOf } from '../app/seedWallets.ts';

// The bench agent's origin: a domain Kuira Labs controls, with a label of its
// own so its grants never share an origin with midnight-mandate's.
const AGENT_CLIENT_ID = 'rdns:io.github.kuiralabs.bench-agent';

const USAGE = `usage: node scripts/agentRequest.ts <account address> [slot] [${ARMS.join(' | ')}] [payee contract]`;
const [account, slotArgument = '0', armArgument = 'v1', payeeContract] = process.argv.slice(2);
const arm = ARMS.find((candidate) => candidate === armArgument);
if (account === undefined || arm === undefined) throw new Error(USAGE);
const request =
  payeeContract === undefined
    ? requestGrant(account, AGENT_CLIENT_ID, Number(slotArgument), shieldedAddressOf(MERCHANT_SEED).coinPublicKey, 2, arm)
    : requestGrant(account, AGENT_CLIENT_ID, Number(slotArgument), fromHex(payeeContract, 32), 3, arm);
writeGrantRequest(request);
console.log(`grant request for slot ${request.slot} as ${request.clientId}, ${request.granteeKey.arm} grantee: read_pk ${hexOf(request.readPk)}, paying ${request.payToKind === 0 ? 'any coin key' : `${request.payToKind === 3 ? 'contract' : 'coin key'} ${hexOf(request.payTo)}`}`);
console.log(`link for the owner: ${grantRequestLink(request)}`);
