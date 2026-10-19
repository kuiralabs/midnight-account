// The owner's account as the owner sees it, read without a wallet: its public
// state, the coins it holds (found by the inbox walk under every encryption
// secret the owner's records keep), the roster of grants the owner issued,
// and the device's use counter. Nothing here signs, pays, proves or writes.

import { fromHex } from '@kuiralabs/midnight-account';
import type { Ledger } from '../managed/Account/contract/index.js';
import { type DiscoveredCoin, readAccountZswap, walkInbox } from './coins.ts';
import type { Network } from './context.ts';
import { type OwnerDevice, recoverUseCounter } from './device.ts';
import type { OwnerStore, Roster } from './ownerStore.ts';
import { accountReader } from './reader.ts';
import { ownerRecordOf, ownerSecretsOf } from './session.ts';

export type OwnerView = {
  readonly address: string;
  readonly ledger: Ledger;
  // Every coin the walk finds, spent ones marked as spent.
  readonly coins: readonly DiscoveredCoin[];
  readonly roster: Roster;
  // The device's live entry; undefined before the boot device is activated.
  readonly useCounter: bigint | undefined;
};

export const readOwnerView = async (network: Network, store: OwnerStore, device: OwnerDevice): Promise<OwnerView> => {
  const record = ownerRecordOf(store);
  const address = record.contractAddress;
  const self = fromHex(address, 32);
  const ledger = await accountReader(network, address).readLedger();
  const coins = walkInbox(ledger, ownerSecretsOf(record), self, await readAccountZswap(network, address));
  const useCounter = ledger.device_count > 0n ? recoverUseCounter(ledger, self, device.arm, device.pk) : undefined;
  return { address, ledger, coins, roster: store.readRoster(), useCounter };
};
