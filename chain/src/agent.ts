// An agent holding a scoped grant on the account (grants draft sections 3,
// 6.4, 8 and 9): the request it sends the owner, and its session on chain.
// The agent's fees are paid by the connection's wallet; it keeps its own
// coin store, and reads the account only through the viewing capability the
// owner sealed to it. Its keys and its running spend are the application's,
// through the identity and the store it gives.

import {
  type Bytes32,
  type GrantRequest,
  type PayeeKind,
  INBOX_ENTRY_BYTES,
  type GrantCall,
  type GrantRecord,
  type SealedCoin,
  type ShieldedWithdrawOperation,
  type Issued,
  fromHex,
  grantIdFor,
  grantOpenings,
  hexOf,
  sealInboxEntry,
  sha256,
  spentCommitPreimage,
  viewMatchesEncKey,
  x25519PublicOf,
} from '@kuiralabs/midnight-account';
import { createUnprovenCallTx, submitCallTx } from '@midnight-ntwrk/midnight-js-contracts';
import { SucceedEntirely, type VersionedFinalizedTransaction } from '@midnight-ntwrk/midnight-js-types';
import { type AccountCircuitArguments, compiledAccount } from './account.ts';
import { proveLedger9 } from './midnightJs.ts';
import type { ShieldedAddress } from './addresses.ts';
import { type DiscoveredCoin, changeCoinOf, readAccountZswap, sentCoinOf, walkInbox } from './coins.ts';
import { type UnprovenCall, payeeProviders, submitComposed, withClaim } from './compose.ts';
import type { Connection } from './connect.ts';
import { classifying } from './errors.ts';
import type { Grantee } from './grantee.ts';
import { type IssuedResponse, type MailboxGrant, grantFromMessages, readMailbox } from './mailbox.ts';
import { PRIVATE_STATE_ID, type PrivateStateLocation } from './providers.ts';

// Who the agent is on an account: the account, its origin, its grantee key
// and the read secret the owner seals the account's view to (the vault key
// section 8 item 1 names for agents).
export type AgentIdentity = {
  readonly account: string;
  readonly clientId: string;
  readonly grantee: Grantee;
  readonly readSecret: Bytes32;
};

// The one running figure only the agent tracks in the clear, per grant
// incarnation: the cumulative value that grant has released (section 6.4),
// and the amounts of spends submitted but not yet settled. The record's
// `spent_commit` settles them, so a spend that lands while the agent dies, or
// after its submission reported failure, is never lost. Every one of them is
// signed over the same record nonce, so at most one can land.
export type RunningSpend = { readonly spent: bigint; readonly pending: readonly bigint[] };

// What the agent keeps through the application: per grant incarnation, the
// running spend (written before a spend is submitted, and again once it
// settles); and the owner's response, when it came off chain. An incarnation
// is the grant id with the record's `issued_at`, so a grant re-issued over a
// tombstone (section 7.1) starts from zero.
export type AgentStore = {
  readonly runningSpend: (incarnation: string) => RunningSpend;
  readonly keepRunningSpend: (incarnation: string, running: RunningSpend) => void;
  readonly response: (grantId: Bytes32) => IssuedResponse | undefined;
};

// The running spend the agent's store holds does not open the grant record's
// spent_commit, so nothing is signed over it. The figure is the agent's own
// and private (the record commits to it to hide it), so it is a property,
// never part of the message an application may pass on.
export class RunningSpendMismatchError extends Error {
  override readonly name = 'RunningSpendMismatchError';
  readonly spent: bigint;

  constructor(spent: bigint) {
    super("the agent's running spend does not open the grant record's spent_commit: its store and the chain disagree");
    this.spent = spent;
  }
}

// The request for a grant at `slot` (section 9), naming whom the grant may
// pay: one coin key or contract, or any coin key (kind 0); and, with
// `caller`, the one contract that must call the account to spend under it.
export const grantRequestFor = (identity: AgentIdentity, slot: number, payTo: Bytes32, payToKind: PayeeKind, caller?: Bytes32): GrantRequest => ({
  account: identity.account,
  clientId: identity.clientId,
  slot,
  granteeKey: identity.grantee.key,
  readPk: x25519PublicOf(identity.readSecret),
  payTo,
  payToKind,
  ...(caller === undefined ? {} : { caller }),
});

// A spend proved and balanced, not yet submitted.
export type ProvedSpend = { readonly tx: VersionedFinalizedTransaction; readonly amount: bigint };

export type AgentSession = Awaited<ReturnType<typeof openAgentSession>>;

// With `mailboxOnly`, a response that came off chain is ignored: the agent
// learns its grant from chain alone. `payee` is where a payment to a contract
// keeps the payee's claim, a private-state store of its own, never the agent's.
export type AgentOptions = { readonly mailboxOnly?: boolean; readonly payee: PrivateStateLocation };

// The agent's session for its grant at `slot`, over a connection the caller
// made to the identity's account, whose wallet pays the agent's fees.
export const openAgentSession = async (connection: Connection, slot: number, identity: AgentIdentity, store: AgentStore, { mailboxOnly = false, payee: payeeLocation }: AgentOptions) => {
  if (identity.account !== connection.address) throw new Error(`the connection is to ${connection.address}, not the agent's account ${identity.account}`);
  const { grantee, readSecret } = identity;
  const self: Bytes32 = fromHex(identity.account, 32);
  const grantId = grantIdFor(self, grantee.key, identity.clientId, slot);
  const { providers, readLedger } = connection;

  // What the agent knows of its grant: from the grant mailbox on chain when
  // a current message is there, else from the response that came off chain,
  // the fallback a QR code or link carries. Both hold the same sealed message, verified
  // the same way against the record and the account's enc_key.
  type Learned = { readonly grant: MailboxGrant; readonly source: 'mailbox' | 'off chain' };
  const learn = async (): Promise<Learned | undefined> => {
    const state = await readLedger();
    const fromChain = readMailbox(state, readSecret, grantId, self);
    if (fromChain !== undefined) return { grant: fromChain, source: 'mailbox' };
    const response = mailboxOnly ? undefined : store.response(grantId);
    if (response === undefined) return undefined;
    if (hexOf(response.grantId) !== hexOf(grantId) || response.slot !== slot) throw new Error('the response that came off chain is for another grant');
    const fallback = grantFromMessages(state, readSecret, grantId, self, response.parts);
    return fallback === undefined ? undefined : { grant: fallback, source: 'off chain' };
  };
  const first = await learn();
  if (first === undefined) throw new Error('no current response for this grant, in the mailbox or off chain: reconnect to the owner');
  let learned: Learned = first;
  const scope = learned.grant.scope;
  const issued: Issued = { clientId: identity.clientId, slot, scope };

  // After a rotation the owner re-seals, through the mailbox: a stale secret
  // is replaced by reading it again, and only a missing re-seal is an error.
  // A grant re-issued under the same id while the session runs has another
  // salt and another running spend, so it needs a session of its own.
  const assertViewLive = async (): Promise<void> => {
    if (viewMatchesEncKey(learned.grant.encSecret, (await readLedger()).enc_key)) return;
    const relearned = await learn();
    if (relearned === undefined) throw new Error('the viewing capability is not the current enc_key: reconnect to the owner');
    if (hexOf(relearned.grant.scope.salt) !== hexOf(scope.salt)) throw new Error('the grant was re-issued while this session ran: open a new session');
    learned = relearned;
  };

  const record = async (): Promise<GrantRecord> => {
    const { grants } = await readLedger();
    if (!grants.member(grantId)) throw new Error('the account holds no record of this grant');
    const { issued_at: issuedAt, nonce } = grants.lookup(grantId);
    return { grantId, issuedAt, nonce };
  };

  // MIP-0012 section 6.5 under the delegated secret.
  const readCoins = async (): Promise<readonly DiscoveredCoin[]> => {
    await assertViewLive();
    return walkInbox(await readLedger(), [learned.grant.encSecret], self, await readAccountZswap(connection.context.network, connection.address));
  };

  // This incarnation's running spend, as the store holds it.
  const key = `${hexOf(grantId)}@${(await record()).issuedAt}`;
  let running = store.runningSpend(key);
  const keep = (next: RunningSpend): void => {
    running = next;
    store.keepRunningSpend(key, next);
  };
  const spent = (): bigint => running.spent;
  const pending = (): readonly bigint[] => running.pending;

  const markPending = (amount: bigint): void => keep({ spent: spent(), pending: [...pending(), amount] });

  // A settled spend advances the record's nonce, so no other pending spend
  // can land any more.
  const recordSpend = (amount: bigint): void => keep({ spent: spent() + amount, pending: [] });

  // The running spend checked against the record's `spent_commit`: a pending
  // spend that landed is counted, and any other disagreement is refused
  // rather than signed over.
  const settleSpent = async (): Promise<void> => {
    const onChain = hexOf((await readLedger()).grants.lookup(grantId).spent_commit);
    const commitOf = (value: bigint): string => hexOf(sha256(spentCommitPreimage(scope.salt, value)));
    if (commitOf(spent()) === onChain) return;
    const landed = pending().find((amount) => commitOf(spent() + amount) === onChain);
    if (landed === undefined) throw new RunningSpendMismatchError(spent());
    recordSpend(landed);
  };
  await settleSpent();

  // Section 6.4: a payment of `amount` to the merchant from one coin the
  // scope admits, on the grantee's arm. The change is sealed to the current
  // enc_key before the proof exists; the witness is handed exactly this coin.
  // The payment's output is encrypted to the merchant's encryption key, so
  // the merchant's wallet finds the coin; the grant pins only the coin key.
  // What both shielded twins share: the view checked live, the change sealed
  // to the current enc_key, the witness handed exactly this coin, and the
  // record and openings the call is signed over.
  const prepareSpend = async (coin: DiscoveredCoin, operation: ShieldedWithdrawOperation, recipient: Bytes32, amount: bigint) => {
    await assertViewLive();
    const encPk = (await readLedger()).enc_key;
    const change = changeCoinOf(coin, amount);
    const changeEntry = change === undefined ? new Uint8Array(INBOX_ENTRY_BYTES) : sealInboxEntry(encPk, change);
    const held = { nonce: coin.nonce, color: coin.color, value: coin.value, mtIndex: coin.mtIndex };
    await providers.privateStateProvider.set(PRIVATE_STATE_ID, { coins: { [hexOf(coin.color)]: { ...held, mt_index: coin.mtIndex } } });
    const call: GrantCall = { operation, recipient, color: coin.color, amount, changeEntry, encPk, coin: held };
    return {
      change,
      call,
      head: [{ bytes: recipient }, coin.color, amount, changeEntry, encPk] as const,
      grant: await record(),
      openings: grantOpenings(issued, spent()),
    };
  };

  const base = { compiledContract: compiledAccount, contractAddress: connection.address, privateStateId: PRIVATE_STATE_ID };

  // Section 6.4: a payment of `amount` to the merchant from one coin the
  // scope admits, on the grantee's arm. The payment's output is encrypted to
  // the merchant's encryption key, so the merchant's wallet finds the coin;
  // the grant pins only the coin key.
  const spendCall = async (coin: DiscoveredCoin, merchant: ShieldedAddress, amount: bigint) => {
    const { change, call, head, grant, openings } = await prepareSpend(coin, 'withdraw_shielded', merchant.coinPublicKey, amount);
    const mapped = { ...base, additionalCoinEncPublicKeyMappings: new Map([[hexOf(merchant.coinPublicKey), merchant.encryptionPublicKey]]) };
    if (grantee.arm === 'v1') {
      const args: AccountCircuitArguments<'withdraw_shielded_with_grant_jubjub'> = [...head, ...grantee.authorise(self, grant, call, openings)];
      const options = { ...mapped, circuitId: 'withdraw_shielded_with_grant_jubjub' as const, args };
      return { change, submit: () => classifying(() => submitCallTx(providers, options)), unproven: () => classifying(() => createUnprovenCallTx(providers, options)) };
    }
    const args: AccountCircuitArguments<'withdraw_shielded_with_grant_k256'> = [...head, ...grantee.authorise(self, grant, call, openings)];
    const options = { ...mapped, circuitId: 'withdraw_shielded_with_grant_k256' as const, args };
    return { change, submit: () => classifying(() => submitCallTx(providers, options)), unproven: () => classifying(() => createUnprovenCallTx(providers, options)) };
  };

  // The contract twin as one call of a composed transaction: the payee's
  // claim travels with it (src/compose.ts).
  const unprovenContractSpend = async (coin: DiscoveredCoin, payee: Bytes32, amount: bigint): Promise<UnprovenCall & { readonly change: SealedCoin | undefined }> => {
    const { change, call, head, grant, openings } = await prepareSpend(coin, 'withdraw_shielded_to_contract', payee, amount);
    if (grantee.arm === 'v1') {
      const args: AccountCircuitArguments<'withdraw_shielded_to_contract_with_grant_jubjub'> = [...head, ...grantee.authorise(self, grant, call, openings)];
      const unproven = await classifying(() => createUnprovenCallTx(providers, { ...base, circuitId: 'withdraw_shielded_to_contract_with_grant_jubjub', args }));
      return { circuitId: 'withdraw_shielded_to_contract_with_grant_jubjub', unprovenTx: unproven.private.unprovenTx, change };
    }
    const args: AccountCircuitArguments<'withdraw_shielded_to_contract_with_grant_k256'> = [...head, ...grantee.authorise(self, grant, call, openings)];
    const unproven = await classifying(() => createUnprovenCallTx(providers, { ...base, circuitId: 'withdraw_shielded_to_contract_with_grant_k256', args }));
    return { circuitId: 'withdraw_shielded_to_contract_with_grant_k256', unprovenTx: unproven.private.unprovenTx, change };
  };

  // Pays a contract under the grant, in one transaction with the payee's
  // claim of the coin sent; the running spend advances once it lands.
  const payContract = async (coin: DiscoveredCoin, payee: string, amount: bigint) => {
    await settleSpent();
    const send = await unprovenContractSpend(coin, fromHex(payee, 32), amount);
    const sent = sentCoinOf(coin, amount);
    const composed = await withClaim(await payeeProviders(connection.context, connection.wallet, payee, payeeLocation), payee, sent, send);
    markPending(amount);
    try {
      const finalized = await submitComposed(providers, composed);
      if (finalized.status !== SucceedEntirely) throw new Error(`the composed payment did not succeed entirely: ${finalized.status}`);
      recordSpend(amount);
      return { finalized, sent, change: send.change };
    } catch (error) {
      await settleSpent();
      throw error;
    }
  };

  // Proves, balances and submits in one go; the running spend advances once
  // the call lands.
  const spendShielded = async (coin: DiscoveredCoin, merchant: ShieldedAddress, amount: bigint) => {
    await settleSpent();
    const { submit, change } = await spendCall(coin, merchant, amount);
    markPending(amount);
    try {
      const result = await submit();
      recordSpend(amount);
      // The coin the merchant received: the opening a seller checks a payment by (x402's proof).
      return { result, change, sent: sentCoinOf(coin, amount) };
    } catch (error) {
      await settleSpent();
      throw error;
    }
  };

  // Proves and balances now, for a submission later: the transaction as the
  // node will see it, with every check but the node's own already passed.
  const proveShieldedSpend = async (coin: DiscoveredCoin, merchant: ShieldedAddress, amount: bigint): Promise<ProvedSpend> => {
    await settleSpent();
    const unproven = await (await spendCall(coin, merchant, amount)).unproven();
    const proven = await proveLedger9(providers.proofProvider, unproven.private.unprovenTx);
    return { tx: await providers.walletProvider.balanceTx(proven), amount };
  };

  // Submits a spend proved earlier and waits for the node's verdict; the
  // running spend advances only if the call succeeded.
  const submitProved = async ({ tx, amount }: ProvedSpend) => {
    markPending(amount);
    try {
      const data = await classifying(async () => providers.publicDataProvider.watchForTxData(await providers.midnightProvider.submitTx(tx)));
      if (data.status === SucceedEntirely) recordSpend(amount);
      else await settleSpent();
      return data;
    } catch (error) {
      await settleSpent();
      throw error;
    }
  };

  return { ...connection, grantee, grantId, payContract, unprovenContractSpend, scope, source: (): Learned["source"] => learned.source, spent, readCoins, spendShielded, proveShieldedSpend, submitProved };
};
