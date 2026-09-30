// An agent holding a scoped grant on the account (grants draft sections 3,
// 6.4, 8 and 9): its vault, the request it sends the owner and the response
// it gets back, and its session on chain. The agent pays its own fees from
// its own wallet, keeps its own coin store, and reads the account only
// through the viewing capability the owner sealed to it.
//
// The request and response are the off-chain messages of section 9, carried
// here as files in chain/.state/, which git ignores.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  type Bytes32,
  INBOX_ENTRY_BYTES,
  type GrantCall,
  type GrantRecord,
  type GrantScope,
  type Issued,
  type Point,
  assertNormalisedClientId,
  assertRecipientKind,
  fromHex,
  grantChallengePreimage,
  grantIdFor,
  grantOpenings,
  hexOf,
  openView,
  sealInboxEntry,
  sha256,
  signV1,
  spentCommitPreimage,
  v1PublicKey,
  v1SecretKey,
  viewMatchesEncKey,
  x25519KeyPair,
  x25519PublicOf,
} from '../../src/index.ts';
import { createUnprovenCallTx, submitCallTx } from '@midnight-ntwrk/midnight-js-contracts';
import { SucceedEntirely, type VersionedFinalizedTransaction } from '@midnight-ntwrk/midnight-js-types';
import { type AccountCircuitArguments, compiledAccount } from './account.ts';
import { type DiscoveredCoin, changeCoinOf, readAccountZswap, walkInbox } from './coins.ts';
import { type ShieldedAddress, connect } from './connect.ts';
import { toJubjubPoint } from './device.ts';
import { AGENT_FEE_SEED } from './localnet.ts';
import { AGENT_STORE, PRIVATE_STATE_ID } from './providers.ts';

const STATE_DIR = new URL('../.state/', import.meta.url);
export const AGENT_VAULT = new URL('agent.json', STATE_DIR);
export const GRANT_REQUEST = new URL('grant-request.json', STATE_DIR);
// One response per slot: re-seals after a rotation replace it.
export const grantResponseFile = (slot: number): URL => new URL(`grant-response-${slot}.json`, STATE_DIR);

// ── The off-chain messages, as JSON ─────────────────────────────────────────

type PointJson = { readonly x: string; readonly y: string };
const pointToJson = (point: Point): PointJson => ({ x: point.x.toString(), y: point.y.toString() });
const pointFromJson = (json: PointJson): Point => ({ x: BigInt(json.x), y: BigInt(json.y) });

export type ScopeJson = {
  readonly salt: string;
  readonly withdrawUnshielded: boolean;
  readonly withdrawShielded: boolean;
  readonly withdrawShieldedToContract: boolean;
  readonly read: boolean;
  readonly object: { readonly color: string; readonly recipientKind: number; readonly recipient: string; readonly maxCoinValue: string };
  readonly perCallCap: string;
  readonly cap: string;
  readonly expiresAt: string;
  readonly rpIdHash: string;
  readonly readPkHash: string;
  readonly windowLen: string;
  readonly windowCap: string;
};

export const scopeToJson = (scope: GrantScope): ScopeJson => ({
  salt: hexOf(scope.salt),
  withdrawUnshielded: scope.withdrawUnshielded,
  withdrawShielded: scope.withdrawShielded,
  withdrawShieldedToContract: scope.withdrawShieldedToContract,
  read: scope.read,
  object: {
    color: hexOf(scope.object.color),
    recipientKind: scope.object.recipientKind,
    recipient: hexOf(scope.object.recipient),
    maxCoinValue: scope.object.maxCoinValue.toString(),
  },
  perCallCap: scope.perCallCap.toString(),
  cap: scope.cap.toString(),
  expiresAt: scope.expiresAt.toString(),
  rpIdHash: hexOf(scope.rpIdHash),
  readPkHash: hexOf(scope.readPkHash),
  windowLen: scope.windowLen.toString(),
  windowCap: scope.windowCap.toString(),
});

export const scopeFromJson = (json: ScopeJson): GrantScope => ({
  salt: fromHex(json.salt, 32),
  withdrawUnshielded: json.withdrawUnshielded,
  withdrawShielded: json.withdrawShielded,
  withdrawShieldedToContract: json.withdrawShieldedToContract,
  read: json.read,
  object: {
    color: fromHex(json.object.color, 32),
    recipientKind: assertRecipientKind(json.object.recipientKind),
    recipient: fromHex(json.object.recipient, 32),
    maxCoinValue: BigInt(json.object.maxCoinValue),
  },
  perCallCap: BigInt(json.perCallCap),
  cap: BigInt(json.cap),
  expiresAt: BigInt(json.expiresAt),
  rpIdHash: fromHex(json.rpIdHash, 32),
  readPkHash: fromHex(json.readPkHash, 32),
  windowLen: BigInt(json.windowLen),
  windowCap: BigInt(json.windowCap),
});

// What the agent asks for: its grantee key and read key, the origin it
// signs as, the slot, and the merchant key it wants to pay.
export type GrantRequest = {
  readonly account: string;
  readonly clientId: string;
  readonly slot: number;
  readonly granteePk: Point;
  readonly readPk: Bytes32;
  readonly payTo: Bytes32;
};
type GrantRequestJson = {
  readonly account: string;
  readonly clientId: string;
  readonly slot: number;
  readonly granteePk: PointJson;
  readonly readPk: string;
  readonly payTo: string;
};

export const writeGrantRequest = (request: GrantRequest): void =>
  writeFileSync(
    GRANT_REQUEST,
    JSON.stringify({ ...request, granteePk: pointToJson(request.granteePk), readPk: hexOf(request.readPk), payTo: hexOf(request.payTo) } satisfies GrantRequestJson, null, 2),
  );

export const readGrantRequest = (): GrantRequest => {
  const json: GrantRequestJson = JSON.parse(readFileSync(GRANT_REQUEST, 'utf8'));
  return {
    account: json.account,
    clientId: assertNormalisedClientId(json.clientId),
    slot: json.slot,
    granteePk: pointFromJson(json.granteePk),
    readPk: fromHex(json.readPk, 32),
    payTo: fromHex(json.payTo, 32),
  };
};

// What the owner returns (section 9.6): the grant, its scope and salt, and
// the viewing capability sealed to the agent's read key, base64url as `view`
// (section 8 item 3).
export type GrantResponse = { readonly grantId: Bytes32; readonly slot: number; readonly scope: GrantScope; readonly view: Uint8Array };
type GrantResponseJson = { readonly grantId: string; readonly slot: number; readonly scope: ScopeJson; readonly view: string };

export const writeGrantResponse = (response: GrantResponse): void =>
  writeFileSync(
    grantResponseFile(response.slot),
    JSON.stringify(
      { grantId: hexOf(response.grantId), slot: response.slot, scope: scopeToJson(response.scope), view: Buffer.from(response.view).toString('base64url') } satisfies GrantResponseJson,
      null,
      2,
    ),
  );

export const readGrantResponse = (slot: number): GrantResponse => {
  const json: GrantResponseJson = JSON.parse(readFileSync(grantResponseFile(slot), 'utf8'));
  return { grantId: fromHex(json.grantId, 32), slot: json.slot, scope: scopeFromJson(json.scope), view: new Uint8Array(Buffer.from(json.view, 'base64url')) };
};

// ── The vault ───────────────────────────────────────────────────────────────

// The agent's secrets, and per slot the one running figure only it tracks in
// the clear: the cumulative value that grant has released (section 6.4). The
// read key is the vault key section 8 item 1 names for agents. `pending`
// lists the amounts of spends submitted but not yet settled; the record's
// `spent_commit` settles them, so a spend that lands while the agent dies, or
// after its submission reported failure, is never lost. Every one of them is
// signed over the same record nonce, so at most one can land.
type AgentVault = {
  readonly account: string;
  readonly clientId: string;
  readonly granteeSk: string;
  readonly readSecret: string;
  readonly spent: Readonly<Record<string, string>>;
  readonly pending?: Readonly<Record<string, readonly string[]>>;
};

const readVault = (): AgentVault => JSON.parse(readFileSync(AGENT_VAULT, 'utf8'));
const writeVault = (vault: AgentVault): void => writeFileSync(AGENT_VAULT, JSON.stringify(vault, null, 2), { mode: 0o600 });

// The request for a grant at `slot`, from the vault, which is created on
// first use.
export const requestGrant = (account: string, clientId: string, slot: number, payTo: Bytes32): GrantRequest => {
  if (!existsSync(AGENT_VAULT)) {
    writeVault({ account, clientId: assertNormalisedClientId(clientId), granteeSk: v1SecretKey().toString(), readSecret: hexOf(x25519KeyPair().secret), spent: {} });
  }
  const vault = readVault();
  if (vault.account !== account || vault.clientId !== clientId) throw new Error('the agent vault belongs to another account or origin');
  return { account, clientId, slot, granteePk: v1PublicKey(BigInt(vault.granteeSk)), readPk: x25519PublicOf(fromHex(vault.readSecret, 32)), payTo };
};

// ── The agent on chain ──────────────────────────────────────────────────────

const SPEND_CIRCUIT = 'withdraw_shielded_with_grant_jubjub' as const;

// A spend proved and balanced, not yet submitted.
export type ProvedSpend = { readonly tx: VersionedFinalizedTransaction; readonly amount: bigint };

export type AgentSession = Awaited<ReturnType<typeof openAgent>>;

// The agent's session for its grant at `slot`.
export const openAgent = async (slot: number) => {
  let vault = readVault();
  const response = readGrantResponse(slot);
  const connection = await connect(vault.account, AGENT_FEE_SEED, AGENT_STORE);
  const { account, self, providers, readLedger } = connection;
  const granteeSk = BigInt(vault.granteeSk);
  const granteePk = v1PublicKey(granteeSk);
  const issued: Issued = { clientId: vault.clientId, slot, scope: response.scope };
  const grantId = grantIdFor(self, { arm: 'v1', pk: granteePk }, issued.clientId, slot);
  if (hexOf(grantId) !== hexOf(response.grantId)) throw new Error('the response names a grant this key, origin and slot do not give');
  const spent = (): bigint => BigInt(vault.spent[String(slot)] ?? '0');

  // Section 8 item 3: the capability is live only if it opens and is the
  // account's current enc_key.
  const viewSecret = openView(fromHex(vault.readSecret, 32), grantId, self, response.view);
  if (viewSecret === undefined) throw new Error('the viewing capability does not open under this read key');
  const assertViewLive = async (): Promise<void> => {
    if (!viewMatchesEncKey(viewSecret, (await readLedger()).enc_key)) throw new Error('the viewing capability is not the current enc_key: reconnect to the owner');
  };
  await assertViewLive();

  const record = async (): Promise<GrantRecord> => {
    const { grants } = await readLedger();
    if (!grants.member(grantId)) throw new Error('the account holds no record of this grant');
    const { issued_at: issuedAt, nonce } = grants.lookup(grantId);
    return { grantId, issuedAt, nonce };
  };

  // The grant authorisation in section 6.1's order.
  const authorise = (grant: GrantRecord, call: GrantCall) => {
    const { sigR, s, grindNonce } = signV1(granteeSk, (announcement, grind) =>
      grantChallengePreimage(self, { arm: 'v1', pk: granteePk, sigR: announcement, grindNonce: grind }, grant, call),
    );
    return [toJubjubPoint(granteePk), ...grantOpenings(issued, spent()), toJubjubPoint(sigR), s, grindNonce] as const;
  };

  // MIP-0012 section 6.5 under the delegated secret.
  const readCoins = async (): Promise<readonly DiscoveredCoin[]> =>
    walkInbox(await readLedger(), [viewSecret], self, await readAccountZswap(connection.address));

  // Section 6.4: the arguments of a payment of `amount` to the merchant key
  // from one coin the scope admits. The change is sealed to the current
  // enc_key before the proof exists; the witness is handed exactly this coin.
  const spendArguments = async (coin: DiscoveredCoin, recipient: Bytes32, amount: bigint) => {
    await assertViewLive();
    const encPk = (await readLedger()).enc_key;
    const change = changeCoinOf(coin, amount);
    const changeEntry = change === undefined ? new Uint8Array(INBOX_ENTRY_BYTES) : sealInboxEntry(encPk, change);
    const held = { nonce: coin.nonce, color: coin.color, value: coin.value, mtIndex: coin.mtIndex };
    await providers.privateStateProvider.set(PRIVATE_STATE_ID, { coins: { [hexOf(coin.color)]: { ...held, mt_index: coin.mtIndex } } });
    const call: GrantCall = { operation: 'withdraw_shielded', recipient, color: coin.color, amount, changeEntry, encPk, coin: held };
    const args: AccountCircuitArguments<typeof SPEND_CIRCUIT> = [
      { bytes: recipient },
      coin.color,
      amount,
      changeEntry,
      encPk,
      ...authorise(await record(), call),
    ];
    return { args, change };
  };

  const key = String(slot);
  const pending = (): readonly bigint[] => (vault.pending?.[key] ?? []).map(BigInt);
  const withPending = (amounts: readonly bigint[]): AgentVault => ({ ...vault, pending: { ...vault.pending, [key]: amounts.map(String) } });

  const markPending = (amount: bigint): void => {
    vault = withPending([...pending(), amount]);
    writeVault(vault);
  };

  // A settled spend advances the record's nonce, so no other pending spend
  // can land any more.
  const recordSpend = (amount: bigint): void => {
    vault = { ...withPending([]), spent: { ...vault.spent, [key]: (spent() + amount).toString() } };
    writeVault(vault);
  };

  // The running spend checked against the record's `spent_commit`: a pending
  // spend that landed is counted, and any other disagreement is refused
  // rather than signed over.
  const settleSpent = async (): Promise<void> => {
    const onChain = hexOf((await readLedger()).grants.lookup(grantId).spent_commit);
    const commitOf = (value: bigint): string => hexOf(sha256(spentCommitPreimage(response.scope.salt, value)));
    if (commitOf(spent()) === onChain) return;
    const landed = pending().find((amount) => commitOf(spent() + amount) === onChain);
    if (landed === undefined) throw new Error(`the running spend ${spent()} does not open the record's spent_commit`);
    recordSpend(landed);
  };
  await settleSpent();

  // The call as midnight-js takes it. The payment's output is encrypted to
  // the merchant's encryption key, so the merchant's wallet finds the coin;
  // the grant pins only the coin key.
  const spendOptions = async (coin: DiscoveredCoin, merchant: ShieldedAddress, amount: bigint) => {
    const { args, change } = await spendArguments(coin, merchant.coinPublicKey, amount);
    const options = {
      compiledContract: compiledAccount,
      contractAddress: connection.address,
      circuitId: SPEND_CIRCUIT,
      args,
      privateStateId: PRIVATE_STATE_ID,
      additionalCoinEncPublicKeyMappings: new Map([[hexOf(merchant.coinPublicKey), merchant.encryptionPublicKey]]),
    };
    return { options, change };
  };

  // Proves, balances and submits in one go; the running spend advances once
  // the call lands.
  const spendShielded = async (coin: DiscoveredCoin, merchant: ShieldedAddress, amount: bigint) => {
    await settleSpent();
    const { options, change } = await spendOptions(coin, merchant, amount);
    markPending(amount);
    try {
      const result = await submitCallTx(providers, options);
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
    const { options } = await spendOptions(coin, merchant, amount);
    const unproven = await createUnprovenCallTx(providers, options);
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

  return { ...connection, grantId, scope: response.scope, spent, readCoins, spendShielded, proveShieldedSpend, submitProved };
};
