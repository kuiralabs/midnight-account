// Where the SDK meets midnight-js, in one place. midnight-js hands
// transactions and contract state between its parts as era-tagged handles
// (LedgerTransaction, SerializedContractState), keeps private state per
// contract (forContract) and takes the network id and the transaction TTL on
// the providers (config). Everywhere else the SDK works with the ledger's own
// objects, and converts here at midnight-js's edges.

import {
  type FinalizedTx,
  LedgerTransaction,
  type MidnightConfig,
  type MidnightProvider,
  type PublicDataProvider,
  type UnboundTx,
  type UnprovenTx,
  type WalletProvider,
  createLedger9MidnightProvider,
  createLedger9WalletProvider,
} from '@midnightntwrk/midnight-js-types';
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

// The ledger era the account's transactions and state belong to.
const ERA = 'v9';
// ledger-v9 decodes its own transactions and contract state, as midnight-js's
// handles ask a decoder to.
const TRANSACTION_DECODERS = { [ERA]: Transaction } as const;
const STATE_DECODERS = { [ERA]: ContractState } as const;

// How long a transaction midnight-js builds stays valid, given to it on the
// providers.
const TRANSACTION_TTL_SECONDS = 3600;

// A ledger transaction as midnight-js takes one, at each stage.
export const unprovenTxOf = (tx: UnprovenTransaction): UnprovenTx => LedgerTransaction.seal(ERA, 'Unproven', tx);
export const unboundTxOf = (tx: UnboundTransaction): UnboundTx => LedgerTransaction.seal(ERA, 'Unbound', tx);
export const finalizedTxOf = (tx: FinalizedTransaction): FinalizedTx => LedgerTransaction.seal(ERA, 'Finalized', tx);

// The ledger's own transaction behind what midnight-js handed over.
export const unprovenTransactionOf = (tx: UnprovenTx): UnprovenTransaction => tx.deserialize(TRANSACTION_DECODERS) as UnprovenTransaction;
const unboundTransactionOf = (tx: UnboundTx): UnboundTransaction => tx.deserialize(TRANSACTION_DECODERS) as UnboundTransaction;
export const finalizedTransactionOf = (tx: FinalizedTx): FinalizedTransaction => tx.deserialize(TRANSACTION_DECODERS) as FinalizedTransaction;

// A wallet's parts over the ledger's own transactions.
export type WalletParts = {
  readonly getCoinPublicKey: () => string;
  readonly getEncryptionPublicKey: () => string;
  readonly balanceTx: (tx: UnboundTransaction, ttl?: Date) => Promise<FinalizedTransaction>;
};

// A wallet provider over its parts, as midnight-js takes one.
export const walletProviderOf = (parts: WalletParts): WalletProvider =>
  createLedger9WalletProvider({
    getCoinPublicKey: parts.getCoinPublicKey,
    getEncryptionPublicKey: parts.getEncryptionPublicKey,
    balanceTx: (tx, ttl) => parts.balanceTx(unboundTransactionOf(tx), ttl),
  });

// A midnight provider over a submit function on the ledger's own transactions.
export const midnightProviderOf = (submitTx: (tx: FinalizedTransaction) => Promise<TransactionId>): MidnightProvider =>
  createLedger9MidnightProvider((tx) => submitTx(finalizedTransactionOf(tx)));

// What the providers carry beside the providers themselves: the network id
// and the TTL midnight-js reads.
export const midnightConfigOf = (networkId: string): MidnightConfig => ({ networkId, ttlSeconds: TRANSACTION_TTL_SECONDS });

// The ledger's contract state of the contract at `address`, or null when there is none.
export const contractStateAt = async (publicDataProvider: Pick<PublicDataProvider, 'queryContractState'>, address: string): Promise<ContractState | null> => {
  const read = await publicDataProvider.queryContractState(address);
  return read === null ? null : (read.contractState.deserialize(STATE_DECODERS) as ContractState);
};
