// Completes a deploy: inserts every blank entry point's verifier key by
// maintenance updates (src/maintenance.ts), retires the maintenance authority
// with the last of them, then checks that every entry point on chain holds
// the key this build compiled and that no authority remains. Run on its own, it completes the
// account recorded in the profile's owner.json, so an interrupted deploy
// resumes where it stopped.

import { readFileSync } from 'node:fs';
import { findDeployedContract } from '@midnight-ntwrk/midnight-js-contracts';
import { ACCOUNT_CIRCUITS, compiledAccount } from '../src/account.ts';
import { GENESIS_SEED, LOCALNET } from '../src/localnet.ts';
import { insertMissingVerifierKeys } from '../src/maintenance.ts';
import { OWNER_PATHS, stateFile } from '../src/profile.ts';
import { type AccountProviders, PRIVATE_STATE_ID, accountProviders } from '../src/providers.ts';

// Inserts the missing keys and retires the maintenance authority with the
// last of them (the grants draft section 6.7 MUST), then checks the result.
export const completeDeploy = async (providers: AccountProviders, address: string): Promise<void> => {
  for (const batch of await insertMissingVerifierKeys(providers, address, ACCOUNT_CIRCUITS, { retireAuthority: true })) {
    const retired = batch.retiredAuthority ? ', authority retired' : '';
    console.log(`maintenance update: ${batch.circuits.length} keys, ${batch.bytes} bytes, ${batch.seconds.toFixed(1)} s${retired}`);
  }
  await findDeployedContract(providers, { compiledContract: compiledAccount, contractAddress: address, privateStateId: PRIVATE_STATE_ID });
  const state = await providers.publicDataProvider.queryContractState(address);
  const authority = state?.maintenanceAuthority;
  if (authority === undefined || authority.committee.length !== 0) throw new Error('the maintenance authority was not retired');
  console.log(`all ${ACCOUNT_CIRCUITS.length} verifier keys on chain match the build; the maintenance authority is retired (counter ${authority.counter})`);
};

// Run as a script, the genesis wallet pays; testkit-js is loaded only then.
if (import.meta.main) {
  const { MidnightWalletProvider, createDefaultTestLogger } = await import('@midnight-ntwrk/testkit-js');
  const owner: { readonly contractAddress: string } = JSON.parse(readFileSync(stateFile('owner.json'), 'utf8'));
  const wallet = await MidnightWalletProvider.build(createDefaultTestLogger(), LOCALNET, GENESIS_SEED);
  await wallet.start(true);
  try {
    const providers = accountProviders(wallet, OWNER_PATHS);
    providers.privateStateProvider.setContractAddress(owner.contractAddress);
    await completeDeploy(providers, owner.contractAddress);
  } finally {
    await wallet.stop();
  }
}
