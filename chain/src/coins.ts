// MIP-0012 section 6.5: the account's shielded coins, discovered from public
// chain data and the account encryption secret alone.
//
// The inbox walk opens every entry of `inbox[0 .. inbox_count)`, and verifies
// each candidate by recomputing its commitment against the ledger's own
// `zswapOutput` events for the account. Those events come from the indexer's
// `contractActions` subscription, the surface section 6.5 asks for that
// enumerates a contract's transactions. Each event carries the commitment's
// `mt_index`, so no position window or candidate retry is needed. A coin is
// spent when its nullifier appears among the account's `zswapInput` events.

import {
  CompactTypeBoolean,
  CompactTypeBytes,
  CompactTypeField,
  CompactTypeUnsignedInteger,
  CompactTypeVector,
  MAX_FIELD,
  convertBytesToUint,
  degradeToTransient,
  transientHash,
  upgradeFromTransient,
} from '@midnight-ntwrk/compact-runtime';
import { Event, type EventDetails, runtimeCoinCommitment, runtimeCoinNullifier } from '@midnight-ntwrk/midnight-js-protocol/ledger';
import { type Bytes32, type SealedCoin, ascii, fromHex, hexOf, openInboxEntry } from '@kuiralabs/midnight-account';
import type { Ledger } from '../managed/Account/contract/index.js';
import type { AccountPrivateState, StoredCoin } from './account.ts';
import type { Network } from './context.ts';
import { queryIndexer, subscribeIndexer } from './indexer.ts';

// The shapes the runtime reads a `ShieldedCoinInfo` and a contract-side
// `Either` in: Bytes<32>, Bytes<32>, Uint<128>, and Boolean, Bytes<32>,
// Bytes<32>. The contract side leaves its left arm zero, which is the unit
// the ledger requires there.
const BYTES_32 = new CompactTypeBytes(32);
const UINT_128 = new CompactTypeUnsignedInteger(2n ** 128n - 1n, 16);
const NO_USER_KEY = new Uint8Array(32);
const NO_CONTRACT = new Uint8Array(32);

const alignedCoin = (coin: SealedCoin) => ({
  value: [...BYTES_32.toValue(coin.nonce), ...BYTES_32.toValue(coin.color), ...UINT_128.toValue(coin.value)],
  alignment: [...BYTES_32.alignment(), ...BYTES_32.alignment(), ...UINT_128.alignment()],
});

const contractSide = (address: Bytes32) => ({
  value: [...CompactTypeBoolean.toValue(false), ...BYTES_32.toValue(NO_USER_KEY), ...BYTES_32.toValue(address)],
  alignment: [...CompactTypeBoolean.alignment(), ...BYTES_32.alignment(), ...BYTES_32.alignment()],
});

const userSide = (coinPublicKey: Bytes32) => ({
  value: [...CompactTypeBoolean.toValue(true), ...BYTES_32.toValue(coinPublicKey), ...BYTES_32.toValue(NO_CONTRACT)],
  alignment: [...CompactTypeBoolean.alignment(), ...BYTES_32.alignment(), ...BYTES_32.alignment()],
});

const bytes32Hex = (value: { readonly value: Uint8Array[] }): string => hexOf(BYTES_32.fromValue([...value.value]));

// The commitment of a coin the contract at `address` receives.
export const contractCoinCommitment = (coin: SealedCoin, address: Bytes32): string =>
  bytes32Hex(runtimeCoinCommitment(alignedCoin(coin), contractSide(address)));

// The commitment of a coin sent to the holder of a shielded coin public key.
export const userCoinCommitment = (coin: SealedCoin, coinPublicKey: Bytes32): string =>
  bytes32Hex(runtimeCoinCommitment(alignedCoin(coin), userSide(coinPublicKey)));

// The nullifier the contract at `address` reveals when it spends the coin.
export const contractCoinNullifier = (coin: SealedCoin, address: Bytes32): string =>
  bytes32Hex(runtimeCoinNullifier(alignedCoin(coin), contractSide(address)));

// What the ledger recorded of the account's shielded coins: each commitment it
// received with its tree index, and each nullifier it revealed.
export type AccountZswap = { readonly outputs: ReadonlyMap<string, bigint>; readonly nullifiers: ReadonlySet<string> };

type ContractActionsPage = { readonly contractActions: { readonly transaction: { readonly hash: string; readonly zswapLedgerEvents?: RawEvents } } };

type ZswapOutput = Extract<EventDetails, { readonly tag: 'zswapOutput' }>;
type ZswapInput = Extract<EventDetails, { readonly tag: 'zswapInput' }>;
const isZswapOutput = (event: EventDetails): event is ZswapOutput => event.tag === 'zswapOutput';
const isZswapInput = (event: EventDetails): event is ZswapInput => event.tag === 'zswapInput';

type RawEvents = readonly { readonly raw: string }[] | undefined;
const zswapEvents = (events: RawEvents): readonly EventDetails[] => (events ?? []).map(({ raw }) => Event.deserialize(fromHex(raw, raw.length / 2)).content);

const LATEST_ACTION = `query ($address: HexEncoded!) { contractAction(address: $address) { transaction { hash } } }`;
// From the genesis block, every action on the contract with its transaction's
// zswap ledger events.
const EVERY_ACTION = `subscription ($address: HexEncoded!) {
  contractActions(address: $address, offset: { height: 0 }) {
    transaction { hash ... on RegularTransaction { zswapLedgerEvents { raw } } }
  }
}`;

export const readAccountZswap = async (network: Network, address: string): Promise<AccountZswap> => {
  const latest = await queryIndexer<{ readonly contractAction: { readonly transaction: { readonly hash: string } } | null }>(network, LATEST_ACTION, { address });
  if (latest.contractAction === null) throw new Error(`the indexer knows no contract at ${address}`);
  const lastHash = latest.contractAction.transaction.hash;

  const outputs = new Map<string, bigint>();
  const nullifiers = new Set<string>();
  const seen = new Set<string>();
  await subscribeIndexer<ContractActionsPage>(network, EVERY_ACTION, { address }, ({ contractActions: { transaction } }) => {
    // One transaction can call the contract more than once.
    if (!seen.has(transaction.hash)) {
      seen.add(transaction.hash);
      for (const event of zswapEvents(transaction.zswapLedgerEvents)) {
        if (isZswapOutput(event) && event.contract === address) outputs.set(event.commitment, event.mtIndex);
        if (isZswapInput(event) && event.contract === address) nullifiers.add(event.nullifier);
      }
    }
    return transaction.hash === lastHash;
  });
  return { outputs, nullifiers };
};

// `keyIndex` is the position, in the secrets the walk was given, of the
// newest one that opens an entry describing the coin: 0 is the current key.
type TransactionPage = { readonly transactions: readonly { readonly zswapLedgerEvents?: RawEvents }[] };
const TRANSACTION_EVENTS = `query ($hash: HexEncoded!) {
  transactions(offset: { hash: $hash }) { ... on RegularTransaction { zswapLedgerEvents { raw } } }
}`;

// The coins one transaction created, by commitment, with the contract that
// owns each (undefined for a user) and its tree index.
export const transactionOutputs = async (network: Network, hash: string): Promise<ReadonlyMap<string, { readonly contract: string | undefined; readonly mtIndex: bigint }>> => {
  const { transactions } = await queryIndexer<TransactionPage>(network, TRANSACTION_EVENTS, { hash });
  const outputs = new Map<string, { readonly contract: string | undefined; readonly mtIndex: bigint }>();
  for (const { zswapLedgerEvents } of transactions) {
    for (const event of zswapEvents(zswapLedgerEvents)) {
      if (isZswapOutput(event)) outputs.set(event.commitment, { contract: event.contract, mtIndex: event.mtIndex });
    }
  }
  return outputs;
};

type SettlementPage = {
  readonly transactions: readonly { readonly transactionResult?: { readonly status: string }; readonly block?: { readonly timestamp: number } }[];
};
const TRANSACTION_SETTLEMENT = `query ($hash: HexEncoded!) {
  transactions(offset: { hash: $hash }) { ... on RegularTransaction { transactionResult { status } block { timestamp } } }
}`;
// The indexer's word for a transaction none of whose effects applied.
const FAILURE = 'FAILURE';

type RawPage = { readonly transactions: readonly { readonly raw?: string }[] };
const TRANSACTION_RAW = `query ($hash: HexEncoded!) {
  transactions(offset: { hash: $hash }) { ... on RegularTransaction { raw } }
}`;

// The transaction's serialized bytes, as hex; undefined when it is not on chain.
export const transactionRaw = async (network: Network, hash: string): Promise<string | undefined> => {
  const { transactions } = await queryIndexer<RawPage>(network, TRANSACTION_RAW, { hash });
  return transactions.find((transaction) => transaction.raw !== undefined)?.raw;
};

// When a transaction landed, if it landed with any effect; undefined when it
// is not on chain or failed entirely.
export const transactionLandedAt = async (network: Network, hash: string): Promise<Date | undefined> => {
  const { transactions } = await queryIndexer<SettlementPage>(network, TRANSACTION_SETTLEMENT, { hash });
  const landed = transactions.find((transaction) => transaction.transactionResult !== undefined && transaction.transactionResult.status !== FAILURE && transaction.block !== undefined);
  return landed?.block === undefined ? undefined : new Date(landed.block.timestamp);
};

export type DiscoveredCoin = SealedCoin & {
  readonly inboxIndex: bigint;
  readonly keyIndex: number;
  readonly mtIndex: bigint;
  readonly isSpent: boolean;
};

const opened = (entry: Uint8Array, secrets: readonly Bytes32[]): { readonly coin: SealedCoin; readonly keyIndex: number } | undefined => {
  for (const [keyIndex, secret] of secrets.entries()) {
    const coin = openInboxEntry(secret, entry);
    if (coin !== undefined) return { coin, keyIndex };
  }
  return undefined;
};

// The inbox walk, under `secrets`, newest first. Entries that fail to open,
// and candidates whose commitment the ledger never recorded for this account,
// are skipped. A coin described by several entries (re-encrypted after a
// rotation) is listed once, by its entry under the newest key.
export const walkInbox = (state: Ledger, secrets: readonly Bytes32[], address: Bytes32, zswap: AccountZswap): readonly DiscoveredCoin[] => {
  const byCommitment = new Map<string, DiscoveredCoin>();
  for (let index = 0n; index < state.inbox_count; index++) {
    const found = opened(state.inbox.lookup(index), secrets);
    if (found === undefined) continue;
    const commitment = contractCoinCommitment(found.coin, address);
    const mtIndex = zswap.outputs.get(commitment);
    if (mtIndex === undefined) continue;
    const listed = byCommitment.get(commitment);
    if (listed !== undefined && listed.keyIndex <= found.keyIndex) continue;
    const isSpent = zswap.nullifiers.has(contractCoinNullifier(found.coin, address));
    byCommitment.set(commitment, { ...found.coin, inboxIndex: index, keyIndex: found.keyIndex, mtIndex, isSpent });
  }
  return [...byCommitment.values()];
};

// Compact's `sendShielded` evolves the spent coin's nonce, under a separate
// domain for each output, into the nonces of what it creates:
// transientHash([domain, degradeToTransient(nonce)]), upgraded back to bytes.
const FIELD_PAIR = new CompactTypeVector(2, CompactTypeField);
const evolvedNonce = (domain: string, nonce: Bytes32): Bytes32 => {
  const tag = ascii(domain);
  const domainField = convertBytesToUint(MAX_FIELD, tag.length, tag, 'Field', 'nonce evolution');
  return upgradeFromTransient(transientHash(FIELD_PAIR, [domainField, degradeToTransient(nonce)]));
};
const SENT_NONCE_DOMAIN = 'midnight:kernel:nonce_evolve';
const CHANGE_NONCE_DOMAIN = 'midnight:kernel:nonce_evolve/2';

// The coins a spend of `amount` from `coin` creates: the one sent, and the
// change the contract keeps, if any. A grantee seals the change entry before
// the proof exists, so it computes the change coin here.
export const sentCoinOf = (coin: SealedCoin, amount: bigint): SealedCoin => ({
  nonce: evolvedNonce(SENT_NONCE_DOMAIN, coin.nonce),
  color: coin.color,
  value: amount,
});

export const changeCoinOf = (coin: SealedCoin, amount: bigint): SealedCoin | undefined => {
  if (amount > coin.value) throw new Error(`a spend of ${amount} from a coin of ${coin.value} is not possible`);
  return coin.value === amount ? undefined : { nonce: evolvedNonce(CHANGE_NONCE_DOMAIN, coin.nonce), color: coin.color, value: coin.value - amount };
};

// The wallet-local store the `held_coin` witness reads holds one coin per
// color: of the unspent coins of a color, the largest.
export const coinStore = (coins: readonly DiscoveredCoin[]): AccountPrivateState => {
  const byColor: Record<string, StoredCoin> = {};
  for (const coin of coins) {
    if (coin.isSpent) continue;
    const color = hexOf(coin.color);
    const held = byColor[color];
    if (held === undefined || coin.value > held.value) byColor[color] = { nonce: coin.nonce, color: coin.color, value: coin.value, mt_index: coin.mtIndex };
  }
  return { coins: byColor };
};
