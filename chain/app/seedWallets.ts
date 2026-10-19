// The repository's own parties, each paid by the testkit wallet of a localnet
// seed: the owner by the genesis wallet, the agent by its fee wallet. Only the
// repository's scripts and command line use them, and none of them is part
// of the published package, so nothing a client loads reaches testkit-js. A
// client brings its own wallet instead (connectOver, openSessionOver,
// openAgentSession).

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
import { AGENT_LOCATION, OWNER_LOCATION, OWNER_STORE, PAYEE_LOCATION, benchContext, ownerDevice } from './profile.ts';

// A connection over the testkit wallet of a seed, which it starts and stops.
// The scripts that move the wallet's own funds reach it as `wallet`.
export const connect = async (address: string, walletSeed: string, location: PrivateStateLocation) => {
  const wallet = await MidnightWalletProvider.build(createDefaultTestLogger(), LOCALNET, walletSeed);
  await wallet.start(true);
  try {
    return { ...(await connectOver(benchContext(), address, wallet, location, (): Promise<void> => wallet.stop())), wallet };
  } catch (error) {
    await wallet.stop();
    throw error;
  }
};

// Opens a session over `connection`, closing the connection (and stopping its
// wallet) when the session cannot be opened.
export const openedOver = async <C extends { readonly close: () => Promise<void> }, S>(connection: C, open: (connection: C) => Promise<S>): Promise<S> => {
  try {
    return await open(connection);
  } catch (error) {
    await connection.close();
    throw error;
  }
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
export const openSession = async () => {
  const device = ownerDevice();
  const connection = await connect(ownerRecordOf(OWNER_STORE).contractAddress, GENESIS_SEED, OWNER_LOCATION);
  return openedOver(connection, (opened) => openSessionOver(opened, OWNER_STORE, device, { courier: writeGrantResponse }));
};

// The agent's session over its own fee wallet.
export const openAgent = async (slot: number, options: Partial<AgentOptions> = {}) => {
  const identity = vaultIdentity();
  const connection = await connect(identity.account, AGENT_FEE_SEED, AGENT_LOCATION);
  return openedOver(connection, (opened) => openAgentSession(opened, slot, identity, vaultStore(slot), { payee: PAYEE_LOCATION, ...options }));
};
