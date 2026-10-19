// Completes the deploy of the account recorded in the profile (src/deploy.ts):
// inserts every blank entry point's verifier key, retires the maintenance
// authority with the last of them, and checks the result. An interrupted
// deploy resumes where it stopped. The genesis wallet pays.
//
//   node scripts/completeDeploy.ts

import { MidnightWalletProvider, createDefaultTestLogger } from '@midnight-ntwrk/testkit-js';
import { GENESIS_SEED, LOCALNET } from '../app/localnet.ts';
import { OWNER_LOCATION, OWNER_STORE, benchContext } from '../app/profile.ts';
import { completeDeploy } from '../src/deploy.ts';
import { accountProviders } from '../src/providers.ts';
import { ownerRecordOf } from '../src/session.ts';

const { contractAddress } = ownerRecordOf(OWNER_STORE);
const wallet = await MidnightWalletProvider.build(createDefaultTestLogger(), LOCALNET, GENESIS_SEED);
await wallet.start(true);
try {
  const context = benchContext();
  const providers = accountProviders(context, wallet, OWNER_LOCATION);
  providers.privateStateProvider.setContractAddress(contractAddress);
  await completeDeploy(context, providers, contractAddress);
} finally {
  await wallet.stop();
}
