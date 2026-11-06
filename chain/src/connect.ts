// One party's connection to the deployed account: the context it acts in,
// its fee-paying wallet, its providers and private-state store, the found
// contract, and reads of the account's public state.

import { findDeployedContract } from '@midnight-ntwrk/midnight-js-contracts';
import { type Bytes32, fromHex } from '@kuiralabs/midnight-account';
import type { Ledger } from '../managed/Account/contract/index.js';
import { compiledContract } from './build.ts';

const { ledger } = compiledContract;
import { EMPTY_PRIVATE_STATE, compiledAccount } from './account.ts';
import type { AccountContext } from './context.ts';
import { contractStateAt, privateStatesOf } from './midnightJs.ts';
import { type FeeWallet, PRIVATE_STATE_ID, type PrivateStateLocation, accountProviders } from './providers.ts';

export type Connection = Awaited<ReturnType<typeof connectOver>>;

// A connection over a wallet the caller brings and will close: the account's
// calls need only that it balances and submits (FeeWallet).
export const connectOver = async (context: AccountContext, address: string, wallet: FeeWallet, location: PrivateStateLocation, close: () => Promise<void>) => {
  const providers = accountProviders(context, wallet, location);
  const privateStates = privateStatesOf(providers.privateStateProvider, address);
  // The coin store is rebuilt from chain by every walk, so each session starts
  // it empty rather than trusting what an earlier one left.
  const account = await findDeployedContract(providers, {
    compiledContract: compiledAccount,
    contractAddress: address,
    privateStateId: PRIVATE_STATE_ID,
    initialPrivateState: EMPTY_PRIVATE_STATE,
  });
  const self: Bytes32 = fromHex(address, 32);
  const readLedger = async (): Promise<Ledger> => {
    const state = await contractStateAt(providers.publicDataProvider, address);
    if (state === null) throw new Error(`no contract at ${address}`);
    return ledger(state.data);
  };
  return { context, address, wallet, providers, privateStates, account, self, readLedger, close };
};
