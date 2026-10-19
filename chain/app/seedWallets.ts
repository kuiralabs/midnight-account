// The repository's own parties, each paid by the testkit wallet of a localnet
// seed: the owner by the genesis wallet, the agent by its fee wallet. Only the
// repository's scripts and command line use them, so they are not built, and
// nothing a client loads reaches testkit-js. A client brings its own wallet
// instead (connectOver, openSessionOver, openAgentSession).

import { ZswapSecretKeys } from '@midnight-ntwrk/midnight-js-protocol/ledger';
import { MidnightWalletProvider, createDefaultTestLogger, getShieldedSeed } from '@midnight-ntwrk/testkit-js';
import { fromHex } from '@kuiralabs/midnight-account';
import type { ShieldedAddress } from '../src/addresses.ts';
import { type AgentOptions, openAgentSession } from '../src/agent.ts';
import { connectOver } from '../src/connect.ts';
import type { PrivateStateLocation } from '../src/providers.ts';
import { openSessionOver, ownerRecordOf } from '../src/session.ts';
import { vaultIdentity, vaultStore, writeGrantResponse } from './benchAgent.ts';
import { AGENT_FEE_SEED, GENESIS_SEED, LOCALNET } from './localnet.ts';
import { AGENT_LOCATION, OWNER_LOCATION, OWNER_STORE, PAYEE_LOCATION, benchContext } from './profile.ts';

// A connection over the testkit wallet of a seed, which it starts and stops.
// The scripts that move the wallet's own funds reach it as `wallet`.
export const connect = async (address: string, walletSeed: string, location: PrivateStateLocation) => {
  const wallet = await MidnightWalletProvider.build(createDefaultTestLogger(), LOCALNET, walletSeed);
  await wallet.start(true);
  return { ...(await connectOver(benchContext(), address, wallet, location, (): Promise<void> => wallet.stop())), wallet };
};

// A wallet seed's shielded address, derived as the wallet derives it (the
// Zswap role of account 0, key 0), without syncing that wallet.
export const shieldedAddressOf = (walletSeed: string): ShieldedAddress => {
  const keys = ZswapSecretKeys.fromSeed(getShieldedSeed(walletSeed));
  return { coinPublicKey: fromHex(keys.coinPublicKey, 32), encryptionPublicKey: keys.encryptionPublicKey };
};

// The owner's session paid by the genesis wallet, which the scripts that move
// that wallet's own funds reach as `wallet`. Its responses also go to the
// bench agent's response files.
export const openSession = async () =>
  openSessionOver(await connect(ownerRecordOf(OWNER_STORE).contractAddress, GENESIS_SEED, OWNER_LOCATION), OWNER_STORE, { courier: writeGrantResponse });

// The agent's session over its own fee wallet.
export const openAgent = async (slot: number, options: Partial<AgentOptions> = {}) => {
  const identity = vaultIdentity();
  return openAgentSession(await connect(identity.account, AGENT_FEE_SEED, AGENT_LOCATION), slot, identity, vaultStore(slot), { payee: PAYEE_LOCATION, ...options });
};
