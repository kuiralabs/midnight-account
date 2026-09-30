// Completes a deploy: inserts every blank entry point's verifier key by
// maintenance updates (src/maintenance.ts), then checks that every entry point
// on chain holds the key this build compiled. Run on its own, it completes the
// account recorded in chain/.state/owner.json, so an interrupted deploy
// resumes where it stopped.

import { readFileSync } from 'node:fs';
import { findDeployedContract } from '@midnight-ntwrk/midnight-js-contracts';
import type { MidnightProviders } from '@midnight-ntwrk/midnight-js-types';
import { MidnightWalletProvider, createDefaultTestLogger, initializeMidnightProviders } from '@midnight-ntwrk/testkit-js';
import { ACCOUNT_ARTEFACTS, ACCOUNT_CIRCUITS, type AccountCircuitId, type AccountPrivateState, compiledAccount } from '../src/account.ts';
import { GENESIS_SEED, LOCALNET } from '../src/localnet.ts';
import { insertMissingVerifierKeys } from '../src/maintenance.ts';

export const PRIVATE_STATE_ID = 'account';
export const PRIVATE_STATE_STORE = 'midnight-bench-account';

type AccountProviders = MidnightProviders<AccountCircuitId, string, AccountPrivateState>;

export const accountProviders = (wallet: MidnightWalletProvider): AccountProviders =>
  initializeMidnightProviders<AccountCircuitId, AccountPrivateState>(wallet, LOCALNET, {
    privateStateStoreName: PRIVATE_STATE_STORE,
    zkConfigPath: ACCOUNT_ARTEFACTS,
  });

export const completeDeploy = async (providers: AccountProviders, address: string): Promise<void> => {
  for (const batch of await insertMissingVerifierKeys(providers, address, ACCOUNT_CIRCUITS)) {
    console.log(`maintenance update: ${batch.circuits.length} keys, ${batch.bytes} bytes, ${batch.seconds.toFixed(1)} s`);
  }
  await findDeployedContract(providers, { compiledContract: compiledAccount, contractAddress: address, privateStateId: PRIVATE_STATE_ID });
  console.log(`all ${ACCOUNT_CIRCUITS.length} verifier keys on chain match the build`);
};

if (import.meta.main) {
  const owner: { readonly contractAddress: string } = JSON.parse(readFileSync(new URL('../.state/owner.json', import.meta.url), 'utf8'));
  const wallet = await MidnightWalletProvider.build(createDefaultTestLogger(), LOCALNET, GENESIS_SEED);
  await wallet.start(true);
  try {
    const providers = accountProviders(wallet);
    providers.privateStateProvider.setContractAddress(owner.contractAddress);
    await completeDeploy(providers, owner.contractAddress);
  } finally {
    await wallet.stop();
  }
}
