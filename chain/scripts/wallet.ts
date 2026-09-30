// Starts the genesis wallet on the localnet, waits for it to sync, and prints
// what it holds: the first check that the wallet SDK and the network agree.

import { MidnightWalletProvider, createDefaultTestLogger } from '@midnight-ntwrk/testkit-js';
import { GENESIS_SEED, LOCALNET } from '../src/localnet.ts';

const logger = createDefaultTestLogger();
const provider = await MidnightWalletProvider.build(logger, LOCALNET, GENESIS_SEED);
await provider.start(true);
const state = await provider.wallet.waitForSyncedState();
console.log({
  unshieldedBalances: state.unshielded.balances,
  unshieldedCoins: state.unshielded.availableCoins.length,
  shieldedBalances: state.shielded.balances,
  dustCoins: state.dust.availableCoins.length,
  dustAddress: state.dust.address,
});
await provider.stop();
