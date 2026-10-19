// The account contract as midnight-js takes it: the 0.35.0 build of
// ../account/contract/Account.compact (npm run compile) and its `held_coin` witness
// over the wallet-local coin store.

import { fileURLToPath } from 'node:url';
import type { WitnessContext } from '@midnight-ntwrk/compact-runtime';
import { CompiledContract, type Contract as ContractTypes } from '@midnight-ntwrk/midnight-js-protocol/compact-js';
import { Contract, type Ledger } from '../managed/Account/contract/index.js';

// This package's compiled contract, in compactc's output layout. In the repo
// it is the whole build, proving keys and ZKIR included; built for a client,
// it holds only the contract and its manifest, and the client brings the keys
// (the context's artefact source, src/context.ts, and the cache of
// src/artefacts.ts).
export const ACCOUNT_BUILD = fileURLToPath(new URL('../managed/Account', import.meta.url));

export type StoredCoin = { readonly nonce: Uint8Array; readonly color: Uint8Array; readonly value: bigint; readonly mt_index: bigint };

// MIP-0012 section 6.5: the wallet-local coin store, keyed by color in hex.
export type AccountPrivateState = { readonly coins: Readonly<Record<string, StoredCoin>> };

// The circuits a proof is made for: every impure circuit of the account.
export type AccountCircuitId = ContractTypes.ProvableCircuitId<Contract<AccountPrivateState>>;

// The arguments a circuit takes, in declaration order.
export type AccountCircuitArguments<K extends AccountCircuitId> = ContractTypes.CircuitParameters<Contract<AccountPrivateState>, K>;

export const EMPTY_PRIVATE_STATE: AccountPrivateState = { coins: {} };

// Night, the native token: the all-zero color.
export const NIGHT: Uint8Array = new Uint8Array(32);

const witnesses = {
  held_coin: ({ privateState }: WitnessContext<Ledger, AccountPrivateState>, color: Uint8Array): [AccountPrivateState, StoredCoin] => {
    const coin = privateState.coins[Buffer.from(color).toString('hex')];
    if (coin === undefined) throw new Error(`no held coin of color ${Buffer.from(color).toString('hex')}`);
    return [privateState, coin];
  },
};

// Every circuit a proof is made for, in the build's own order.
const roster = new Contract<AccountPrivateState>(witnesses).provableCircuits;
const isAccountCircuit = (name: string): name is AccountCircuitId => name in roster;
export const ACCOUNT_CIRCUITS: readonly AccountCircuitId[] = Object.keys(roster).filter(isAccountCircuit);

export const compiledAccount = CompiledContract.make<Contract<AccountPrivateState>>('Account', Contract<AccountPrivateState>).pipe(
  CompiledContract.withWitnesses(witnesses),
  CompiledContract.withCompiledFileAssets(ACCOUNT_BUILD),
);
