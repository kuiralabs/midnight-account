// Deploys the account to the localnet in waves (src/deploy.ts), born on a
// fresh owner device key, JubJub (v1) or secp256k1 (k1). The genesis wallet
// pays, and the owner's records go to the profile's directory
// (app/profile.ts).
//
//   node scripts/deploy.ts [v1 | k1]

import { MidnightWalletProvider, createDefaultTestLogger } from '@midnight-ntwrk/testkit-js';
import { ARMS } from '@kuiralabs/midnight-account';
import { GENESIS_SEED, LOCALNET } from '../app/localnet.ts';
import { OWNER_LOCATION, OWNER_STORE, benchContext } from '../app/profile.ts';
import { deployAccount, freshBootDevice } from '../src/deploy.ts';
import { accountProviders } from '../src/providers.ts';

const armArgument = process.argv[2] ?? 'v1';
const arm = ARMS.find((candidate) => candidate === armArgument);
if (arm === undefined) throw new Error(`usage: node scripts/deploy.ts [${ARMS.join(' | ')}]`);

const wallet = await MidnightWalletProvider.build(createDefaultTestLogger(), LOCALNET, GENESIS_SEED);
await wallet.start(true);
try {
  const context = benchContext();
  await deployAccount(context, accountProviders(context, wallet, OWNER_LOCATION), OWNER_STORE, freshBootDevice(arm));
} finally {
  await wallet.stop();
}
