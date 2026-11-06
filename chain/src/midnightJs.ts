// What differs between the two midnight-js lines the SDK runs on, in one
// place. The application installs one (the SDK's peer dependencies): 5.0.0,
// which hands transactions and contract state between its parts as
// era-tagged handles (LedgerTransaction, SerializedContractState), keeps
// private state per contract (forContract) and takes the network id and the
// transaction TTL on the providers (config); or the line stagenet runs
// (5.0.0-beta.6), which passes the ledger's own objects, scopes its private
// state to one contract at a time (setContractAddress) and reads the network
// id from midnight-js-network-id. Which one is installed is read from the
// library itself, never assumed. Everywhere else the SDK works with the
// ledger's own objects, and converts here at midnight-js's edges.

import * as midnightTypes from '@midnight-ntwrk/midnight-js-types';
import type {
  ContractStateAndParametersRead,
  FinalizedTx,
  MidnightConfig,
  MidnightProvider,
  PrivateStateProvider,
  PublicDataProvider,
  UnboundTx,
  UnprovenTx,
  WalletProvider,
} from '@midnight-ntwrk/midnight-js-types';
import {
  ContractState,
  type FinalizedTransaction,
  type PreBinding,
  type Proof,
  type SignatureEnabled,
  Transaction,
  type TransactionId,
  type UnprovenTransaction,
} from '@midnightntwrk/ledger-v9';

// A proven transaction not yet bound: what a wallet balances.
export type UnboundTransaction = Transaction<SignatureEnabled, Proof, PreBinding>;

type Types = typeof midnightTypes;
const installed: Partial<Types> = midnightTypes;

// Whether the installed midnight-js passes ledger values as era-tagged
// handles (5.0.0) rather than as the ledger's own objects (the beta line).
export const usesLedgerHandles: boolean = typeof installed.LedgerTransaction === 'function';

// The ledger era the account's transactions and state belong to.
const ERA = 'v9';
// ledger-v9 decodes its own transactions and contract state, as midnight-js's
// handles ask a decoder to.
const TRANSACTION_DECODERS = { [ERA]: Transaction } as const;
const STATE_DECODERS = { [ERA]: ContractState } as const;

// How long a transaction midnight-js builds stays valid: the hour the beta
// line keeps, given to 5.0.0 on the providers.
const TRANSACTION_TTL_SECONDS = 3600;

const handles = (): NonNullable<Types['LedgerTransaction']> => {
  if (installed.LedgerTransaction === undefined) throw new Error('the installed midnight-js has no transaction handles');
  return installed.LedgerTransaction;
};

// A ledger transaction as the installed midnight-js takes one, at each stage.
export const unprovenTxOf = (tx: UnprovenTransaction): UnprovenTx =>
  usesLedgerHandles ? handles().seal(ERA, 'Unproven', tx) : (tx as unknown as UnprovenTx);
export const unboundTxOf = (tx: UnboundTransaction): UnboundTx =>
  usesLedgerHandles ? handles().seal(ERA, 'Unbound', tx) : (tx as unknown as UnboundTx);
export const finalizedTxOf = (tx: FinalizedTransaction): FinalizedTx =>
  usesLedgerHandles ? handles().seal(ERA, 'Finalized', tx) : (tx as unknown as FinalizedTx);

// The ledger's own transaction behind what the installed midnight-js handed over.
export const unprovenTransactionOf = (tx: UnprovenTx): UnprovenTransaction =>
  usesLedgerHandles ? (tx.deserialize(TRANSACTION_DECODERS) as UnprovenTransaction) : (tx as unknown as UnprovenTransaction);
const unboundTransactionOf = (tx: UnboundTx): UnboundTransaction =>
  usesLedgerHandles ? (tx.deserialize(TRANSACTION_DECODERS) as UnboundTransaction) : (tx as unknown as UnboundTransaction);
export const finalizedTransactionOf = (tx: FinalizedTx): FinalizedTransaction =>
  usesLedgerHandles ? (tx.deserialize(TRANSACTION_DECODERS) as FinalizedTransaction) : (tx as unknown as FinalizedTransaction);

// A wallet's parts over the ledger's own transactions.
export type WalletParts = {
  readonly getCoinPublicKey: () => string;
  readonly getEncryptionPublicKey: () => string;
  readonly balanceTx: (tx: UnboundTransaction, ttl?: Date) => Promise<FinalizedTransaction>;
};

// A wallet provider over its parts, as the installed midnight-js takes one.
export const walletProviderOf = (parts: WalletParts): WalletProvider => {
  if (!usesLedgerHandles || installed.createLedger9WalletProvider === undefined) return parts as unknown as WalletProvider;
  return installed.createLedger9WalletProvider({
    getCoinPublicKey: parts.getCoinPublicKey,
    getEncryptionPublicKey: parts.getEncryptionPublicKey,
    balanceTx: (tx, ttl) => parts.balanceTx(unboundTransactionOf(tx), ttl),
  });
};

// A midnight provider over a submit function on the ledger's own transactions.
export const midnightProviderOf = (submitTx: (tx: FinalizedTransaction) => Promise<TransactionId>): MidnightProvider => {
  if (!usesLedgerHandles || installed.createLedger9MidnightProvider === undefined) return { submitTx } as unknown as MidnightProvider;
  return installed.createLedger9MidnightProvider((tx) => submitTx(finalizedTransactionOf(tx)));
};

// What the providers carry beside the providers themselves: 5.0.0 reads the
// network id and the TTL from here; the beta line reads the network id from
// midnight-js-network-id (context.ts sets it), and the TTL is its own.
export const midnightConfigOf = (networkId: string): MidnightConfig => ({ networkId, ttlSeconds: TRANSACTION_TTL_SECONDS });

// The private states of one contract, as the SDK reads and writes them.
export type ContractPrivateStore<PSI extends string, PS> = {
  readonly set: (id: PSI, state: PS) => Promise<void>;
  readonly get: (id: PSI) => Promise<PS | null>;
};

// The beta line's provider: one contract at a time, chosen by address.
type ScopedPrivateStateProvider<PSI extends string, PS> = {
  readonly setContractAddress: (address: string) => void;
  readonly set: (id: PSI, state: PS) => Promise<void>;
  readonly get: (id: PSI) => Promise<PS | null>;
};

const isScoped = <PSI extends string, PS>(provider: object): provider is ScopedPrivateStateProvider<PSI, PS> =>
  typeof (provider as Partial<ScopedPrivateStateProvider<PSI, PS>>).setContractAddress === 'function';

// The private states of the contract at `address`. On the beta line this
// also points the provider at that contract, where midnight-js's own calls
// then read and write; 5.0.0 finds each call's contract itself.
export const privateStatesOf = <PSI extends string, PS>(provider: PrivateStateProvider<PSI, PS>, address: string): ContractPrivateStore<PSI, PS> => {
  if (!isScoped<PSI, PS>(provider)) return provider.forContract(address);
  provider.setContractAddress(address);
  return {
    set: async (id, state) => {
      provider.setContractAddress(address);
      await provider.set(id, state);
    },
    get: async (id) => {
      provider.setContractAddress(address);
      return provider.get(id);
    },
  };
};

// The ledger's contract state of the contract at `address`, or null when there is none.
export const contractStateAt = async (publicDataProvider: Pick<PublicDataProvider, 'queryContractState'>, address: string): Promise<ContractState | null> => {
  const read: ContractStateAndParametersRead | ContractState | null = await publicDataProvider.queryContractState(address);
  if (read === null) return null;
  if (read instanceof ContractState) return read;
  if ('contractState' in read) return read.contractState.deserialize(STATE_DECODERS) as ContractState;
  // A ContractState of another copy of the ledger: read through its bytes.
  return ContractState.deserialize((read as { serialize(): Uint8Array }).serialize());
};
