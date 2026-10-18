// An agent holding a scoped grant on the account (grants draft sections 3,
// 6.4, 8 and 9): its vault, the request it sends the owner and the response
// it gets back, and its session on chain. The agent pays its own fees from
// its own wallet, keeps its own coin store, and reads the account only
// through the viewing capability the owner sealed to it.
//
// The request and response are the off-chain messages of section 9, carried
// here as files in the profile's state directory (src/profile.ts).

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  type Arm,
  type Bytes32,
  type GrantRequest,
  type SealedResponse,
  type PayeeKind,
  INBOX_ENTRY_BYTES,
  grantRequestFromJson,
  grantRequestToJson,
  sealedResponseFromLink,
  sealedResponseLink,
  type GrantCall,
  type GrantRecord,
  type SealedCoin,
  type ShieldedWithdrawOperation,
  type Issued,
  assertNormalisedClientId,
  fromHex,
  grantIdFor,
  grantOpenings,
  hexOf,
  openView,
  sealInboxEntry,
  sha256,
  spentCommitPreimage,
  viewMatchesEncKey,
  x25519KeyPair,
  x25519PublicOf,
} from '@kuiralabs/midnight-account';
import { createUnprovenCallTx, submitCallTx } from '@midnight-ntwrk/midnight-js-contracts';
import { SucceedEntirely, type VersionedFinalizedTransaction } from '@midnight-ntwrk/midnight-js-types';
import { type AccountCircuitArguments, compiledAccount } from './account.ts';
import { type MailboxGrant, grantFromMessages, readMailbox } from './mailbox.ts';
import { type DiscoveredCoin, changeCoinOf, readAccountZswap, sentCoinOf, walkInbox } from './coins.ts';
import { type UnprovenCall, payeeProviders, submitComposed, withClaim } from './compose.ts';
import type { Connection, ShieldedAddress } from './connect.ts';
import { type Grantee, freshGrantee, granteeFromVault } from './grantee.ts';
import { PAYEE_PATHS, ensureStateDir, stateFile } from './profile.ts';
import { type FeeWallet, PRIVATE_STATE_ID, type ProviderPaths } from './providers.ts';

export const AGENT_VAULT = stateFile('agent.json');
export const GRANT_REQUEST = stateFile('grant-request.json');
// One response per grant, by id: re-seals after a rotation replace it. One
// slot can hold several grants (another key or origin), so a slot names none.
export const grantResponseFile = (grantId: Bytes32): URL => stateFile(`grant-response-${hexOf(grantId)}.json`);

// ── The off-chain messages, as files ────────────────────────────────────────
//
// The messages' forms are the library's (src/grants/messages.ts).

export const writeGrantRequest = (request: GrantRequest): void => writeFileSync(GRANT_REQUEST, JSON.stringify(grantRequestToJson(request), null, 2));

export const readGrantRequest = (): GrantRequest => grantRequestFromJson(JSON.parse(readFileSync(GRANT_REQUEST, 'utf8')));

// The owner's response off chain: the sealed mailbox message, as the link a
// QR code would carry (src/grants/messages.ts).
export type IssuedResponse = SealedResponse & { readonly slot: number };
type ResponseFileJson = { readonly slot: number; readonly link: string };

export const writeGrantResponse = (response: IssuedResponse): void =>
  writeFileSync(grantResponseFile(response.grantId), JSON.stringify({ slot: response.slot, link: sealedResponseLink(response) } satisfies ResponseFileJson, null, 2));

// The response file for `grantId`, if there is one in the sealed form. A file
// in an earlier form is ignored: the mailbox has the response.
export const readGrantResponse = (grantId: Bytes32): IssuedResponse | undefined => {
  if (!existsSync(grantResponseFile(grantId))) return undefined;
  const json: Partial<ResponseFileJson> = JSON.parse(readFileSync(grantResponseFile(grantId), 'utf8'));
  if (json.link === undefined || json.slot === undefined) return undefined;
  return { ...sealedResponseFromLink(json.link), slot: json.slot };
};

// ── The vault ───────────────────────────────────────────────────────────────

// The agent's secrets, and per grant incarnation the one running figure only
// it tracks in the clear: the cumulative value that grant has released
// (section 6.4). An incarnation is the grant id with the record's
// `issued_at`, so a grant re-issued over a tombstone (section 7.1) starts
// from zero. The read key is the vault key section 8 item 1 names for agents. `pending`
// lists the amounts of spends submitted but not yet settled; the record's
// `spent_commit` settles them, so a spend that lands while the agent dies, or
// after its submission reported failure, is never lost. Every one of them is
// signed over the same record nonce, so at most one can land.
//
// `granteeArm` is the grantee key's arm, v1 when absent. Its `granteeSk` is a
// decimal JubJub scalar on v1 and 32 bytes of hex on k1.
type AgentVault = {
  readonly account: string;
  readonly clientId: string;
  readonly granteeArm?: Arm;
  readonly granteeSk: string;
  readonly readSecret: string;
  readonly spent: Readonly<Record<string, string>>;
  readonly pending?: Readonly<Record<string, readonly string[]>>;
};

const readVault = (): AgentVault => JSON.parse(readFileSync(AGENT_VAULT, 'utf8'));
const writeVault = (vault: AgentVault): void => writeFileSync(AGENT_VAULT, JSON.stringify(vault, null, 2), { mode: 0o600 });

const vaultGrantee = (vault: AgentVault): Grantee => granteeFromVault(vault.granteeArm ?? 'v1', vault.granteeSk);

// The request for a grant at `slot`, from the vault, which is created on
// first use with a grantee key on `arm`.
export const requestGrant = (account: string, clientId: string, slot: number, payTo: Bytes32, payToKind: PayeeKind, arm: Arm): GrantRequest => {
  if (!existsSync(AGENT_VAULT)) {
    ensureStateDir();
    const grantee = freshGrantee(arm);
    writeVault({
      account,
      clientId: assertNormalisedClientId(clientId),
      granteeArm: arm,
      granteeSk: grantee.secret,
      readSecret: hexOf(x25519KeyPair().secret),
      spent: {},
    });
  }
  const vault = readVault();
  if (vault.account !== account || vault.clientId !== clientId) throw new Error('the agent vault belongs to another account or origin');
  if ((vault.granteeArm ?? 'v1') !== arm) throw new Error(`the agent vault holds a ${vault.granteeArm ?? 'v1'} grantee key, not ${arm}`);
  return { account, clientId, slot, granteeKey: vaultGrantee(vault).key, readPk: x25519PublicOf(fromHex(vault.readSecret, 32)), payTo, payToKind };
};

// ── The agent on chain ──────────────────────────────────────────────────────

// A spend proved and balanced, not yet submitted.
export type ProvedSpend = { readonly tx: VersionedFinalizedTransaction; readonly amount: bigint };

export type AgentSession = Awaited<ReturnType<typeof openAgentWith>>;

// The agent's session for its grant at `slot`. With `mailboxOnly`, the
// response file is ignored: the agent learns its grant from chain alone.
// `payeePaths` are where a payment to a contract keeps the payee's claim and
// finds its proving artefacts, the profile's own unless the caller names them.
export type AgentOptions = { readonly mailboxOnly?: boolean; readonly payeePaths?: ProviderPaths };

// What a session needs of whoever keeps the agent: its keys, the owner's
// response if it came off chain, and per grant incarnation the running spend
// and the spends submitted but not yet settled (see the vault, below). The
// bench's vault is one keeper; a connector with its own store is another.
export type RunningSpend = { readonly spent: bigint; readonly pending: readonly bigint[] };
export type AgentKeeper = {
  readonly account: string;
  readonly clientId: string;
  readonly grantee: Grantee;
  readonly readSecret: Bytes32;
  readonly response: (grantId: Bytes32) => IssuedResponse | undefined;
  // `incarnation` is the grant id with the record's `issued_at`, so a grant
  // re-issued over a tombstone starts from zero.
  readonly runningSpend: (incarnation: string) => RunningSpend;
  readonly keepRunningSpend: (incarnation: string, running: RunningSpend) => void;
};

// The account the agent's vault names, which its connection must be to.
export const agentAccount = (): string => readVault().account;

// The bench's vault as the keeper for the grant at `slot`. A vault written
// before incarnations kept the figure by slot; it is adopted on first read,
// and the record's spent_commit then confirms or refuses it.
export const vaultKeeper = (slot: number): AgentKeeper => {
  const vault = readVault();
  const legacy = String(slot);
  return {
    account: vault.account,
    clientId: vault.clientId,
    grantee: vaultGrantee(vault),
    readSecret: fromHex(vault.readSecret, 32),
    response: readGrantResponse,
    runningSpend: (incarnation) => {
      let current = readVault();
      if (current.spent[incarnation] === undefined && current.spent[legacy] !== undefined) {
        const { [legacy]: legacySpent, ...spentRest } = current.spent;
        const { [legacy]: legacyPending, ...pendingRest } = current.pending ?? {};
        current = { ...current, spent: { ...spentRest, [incarnation]: legacySpent }, pending: legacyPending === undefined ? pendingRest : { ...pendingRest, [incarnation]: legacyPending } };
        writeVault(current);
      }
      return { spent: BigInt(current.spent[incarnation] ?? '0'), pending: (current.pending?.[incarnation] ?? []).map(BigInt) };
    },
    keepRunningSpend: (incarnation, { spent, pending }) => {
      const current = readVault();
      writeVault({ ...current, spent: { ...current.spent, [incarnation]: spent.toString() }, pending: { ...current.pending, [incarnation]: pending.map(String) } });
    },
  };
};

// The agent's session over a connection the caller made to the vault's
// account, with the wallet that pays its fees: the grantee key, the read
// secret and the running spend are the vault's, whoever pays.
export const openAgentOver = (connection: Connection & { readonly wallet: FeeWallet }, slot: number, options: AgentOptions = {}) =>
  openAgentWith(connection, slot, vaultKeeper(slot), options);

// The agent's session over a connection the caller made to the keeper's
// account, with the wallet that pays its fees, and the keys and running
// spend the keeper holds.
export const openAgentWith = async (connection: Connection & { readonly wallet: FeeWallet }, slot: number, keeper: AgentKeeper, { mailboxOnly = false, payeePaths = PAYEE_PATHS }: AgentOptions = {}) => {
  if (keeper.account !== connection.address) throw new Error(`the connection is to ${connection.address}, not the agent's account ${keeper.account}`);
  const { grantee, readSecret } = keeper;
  const self: Bytes32 = fromHex(keeper.account, 32);
  const grantId = grantIdFor(self, grantee.key, keeper.clientId, slot);
  const { account, providers, readLedger } = connection;

  // What the agent knows of its grant: from the grant mailbox on chain when
  // a current message is there, else from the response file, the fallback a
  // QR code or link would carry. Both hold the same sealed message, verified
  // the same way against the record and the account's enc_key.
  type Learned = { readonly grant: MailboxGrant; readonly source: 'mailbox' | 'response file' };
  const learn = async (): Promise<Learned | undefined> => {
    const state = await readLedger();
    const fromChain = readMailbox(state, readSecret, grantId, self);
    if (fromChain !== undefined) return { grant: fromChain, source: 'mailbox' };
    const response = mailboxOnly ? undefined : keeper.response(grantId);
    if (response === undefined) return undefined;
    if (hexOf(response.grantId) !== hexOf(grantId) || response.slot !== slot) throw new Error('the response file is for another grant');
    const fallback = grantFromMessages(state, readSecret, grantId, self, response.parts);
    return fallback === undefined ? undefined : { grant: fallback, source: 'response file' };
  };
  const first = await learn();
  if (first === undefined) throw new Error('no current response for this grant, in the mailbox or a response file: reconnect to the owner');
  let learned: Learned = first;
  const scope = learned.grant.scope;
  const issued: Issued = { clientId: keeper.clientId, slot, scope };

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
    return walkInbox(await readLedger(), [learned.grant.encSecret], self, await readAccountZswap(connection.address));
  };

  // This incarnation's running spend, as the keeper holds it.
  const key = `${hexOf(grantId)}@${(await record()).issuedAt}`;
  let running = keeper.runningSpend(key);
  const keep = (next: RunningSpend): void => {
    running = next;
    keeper.keepRunningSpend(key, next);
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
    if (landed === undefined) throw new Error(`the running spend ${spent()} does not open the record's spent_commit`);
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
      return { change, submit: () => submitCallTx(providers, options), unproven: () => createUnprovenCallTx(providers, options) };
    }
    const args: AccountCircuitArguments<'withdraw_shielded_with_grant_k256'> = [...head, ...grantee.authorise(self, grant, call, openings)];
    const options = { ...mapped, circuitId: 'withdraw_shielded_with_grant_k256' as const, args };
    return { change, submit: () => submitCallTx(providers, options), unproven: () => createUnprovenCallTx(providers, options) };
  };

  // The contract twin as one call of a composed transaction: the payee's
  // claim travels with it (src/compose.ts).
  const unprovenContractSpend = async (coin: DiscoveredCoin, payee: Bytes32, amount: bigint): Promise<UnprovenCall & { readonly change: SealedCoin | undefined }> => {
    const { change, call, head, grant, openings } = await prepareSpend(coin, 'withdraw_shielded_to_contract', payee, amount);
    if (grantee.arm === 'v1') {
      const args: AccountCircuitArguments<'withdraw_shielded_to_contract_with_grant_jubjub'> = [...head, ...grantee.authorise(self, grant, call, openings)];
      const unproven = await createUnprovenCallTx(providers, { ...base, circuitId: 'withdraw_shielded_to_contract_with_grant_jubjub', args });
      return { circuitId: 'withdraw_shielded_to_contract_with_grant_jubjub', unprovenTx: unproven.private.unprovenTx, change };
    }
    const args: AccountCircuitArguments<'withdraw_shielded_to_contract_with_grant_k256'> = [...head, ...grantee.authorise(self, grant, call, openings)];
    const unproven = await createUnprovenCallTx(providers, { ...base, circuitId: 'withdraw_shielded_to_contract_with_grant_k256', args });
    return { circuitId: 'withdraw_shielded_to_contract_with_grant_k256', unprovenTx: unproven.private.unprovenTx, change };
  };

  // Pays a contract under the grant, in one transaction with the payee's
  // claim of the coin sent; the running spend advances once it lands.
  const payContract = async (coin: DiscoveredCoin, payee: string, amount: bigint) => {
    await settleSpent();
    const send = await unprovenContractSpend(coin, fromHex(payee, 32), amount);
    const sent = sentCoinOf(coin, amount);
    const composed = await withClaim(await payeeProviders(connection.wallet, payee, payeePaths), payee, sent, send);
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
      return { result, change };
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
    const proven = await providers.proofProvider.proveTx({ version: 'v9', tx: unproven.private.unprovenTx });
    return { tx: await providers.walletProvider.balanceTx(proven), amount };
  };

  // Submits a spend proved earlier and waits for the node's verdict; the
  // running spend advances only if the call succeeded.
  const submitProved = async ({ tx, amount }: ProvedSpend) => {
    markPending(amount);
    try {
      const data = await providers.publicDataProvider.watchForTxData(await providers.midnightProvider.submitTx(tx));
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
