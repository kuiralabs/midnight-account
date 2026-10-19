// Deploys the account to the localnet in waves (src/deploy.ts), born on a
// fresh owner device key, JubJub (v1) or secp256k1 (k1), kept in the
// profile's directory before the deploy is submitted. The genesis wallet
// pays, and the owner's records go to the same directory (app/profile.ts).
//
//   node scripts/deploy.ts [v1 | k1]

import { MidnightWalletProvider, createDefaultTestLogger } from '@midnight-ntwrk/testkit-js';
import { ARMS } from '@kuiralabs/midnight-account';
import { GENESIS_SEED, LOCALNET } from '../app/localnet.ts';
import { OWNER_KEYS, OWNER_LOCATION, OWNER_STORE, benchContext } from '../app/profile.ts';
import { deployAccount } from '../src/deploy.ts';
import { freshOwnerDevice } from '../src/device.ts';
import { accountProviders } from '../src/providers.ts';

const armArgument = process.argv[2] ?? 'v1';
const arm = ARMS.find((candidate) => candidate === armArgument);
if (arm === undefined) throw new Error(`usage: node scripts/deploy.ts [${ARMS.join(' | ')}]`);

const wallet = await MidnightWalletProvider.build(createDefaultTestLogger(), LOCALNET, GENESIS_SEED);
await wallet.start(true);
try {
  const context = benchContext();
  await deployAccount(context, accountProviders(context, wallet, OWNER_LOCATION), OWNER_STORE, OWNER_KEYS.read() ?? OWNER_KEYS.keep(freshOwnerDevice(arm)));
} finally {
  await wallet.stop();
}
