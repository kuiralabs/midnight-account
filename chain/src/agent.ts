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
  type GrantKey,
  INBOX_ENTRY_BYTES,
  assertEnvelope,
  type GrantCall,
  type GrantRecord,
  type GrantScope,
  type SealedCoin,
  type ShieldedWithdrawOperation,
  type Issued,
  type Point,
  assertNormalisedClientId,
  assertRecipientKind,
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
} from '../../src/index.ts';
import { createUnprovenCallTx, submitCallTx } from '@midnight-ntwrk/midnight-js-contracts';
import { SucceedEntirely, type VersionedFinalizedTransaction } from '@midnight-ntwrk/midnight-js-types';
import { type AccountCircuitArguments, compiledAccount } from './account.ts';
import { type DiscoveredCoin, changeCoinOf, readAccountZswap, sentCoinOf, walkInbox } from './coins.ts';
import { type UnprovenCall, payeeProviders, submitComposed, withClaim } from './compose.ts';
import { type ShieldedAddress, connect } from './connect.ts';
import { type Grantee, freshGrantee, granteeFromVault } from './grantee.ts';
import { AGENT_FEE_SEED } from './localnet.ts';
import { ensureStateDir, stateFile } from './profile.ts';
import { AGENT_STORE, PRIVATE_STATE_ID } from './providers.ts';

export const AGENT_VAULT = stateFile('agent.json');
export const GRANT_REQUEST = stateFile('grant-request.json');
// One response per grant, by id: re-seals after a rotation replace it. One
// slot can hold several grants (another key or origin), so a slot names none.
export const grantResponseFile = (grantId: Bytes32): URL => stateFile(`grant-response-${hexOf(grantId)}.json`);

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

// What the agent asks for: its grantee key (arm, point and, on k1, the
// envelope) and read key, the origin it signs as, the slot, and whom it
// wants to pay: a shielded coin key (recipient kind 2) or a contract (kind 3),
// section 4.2's kinds.
export type PayeeKind = 2 | 3;
export type GrantRequest = {
  readonly account: string;
  readonly clientId: string;
  readonly slot: number;
  readonly granteeKey: GrantKey;
  readonly readPk: Bytes32;
  readonly payTo: Bytes32;
  readonly payToKind: PayeeKind;
};
type GrantKeyJson = { readonly arm: Arm; readonly pk: PointJson; readonly envelope?: number };
type GrantRequestJson = {
  readonly account: string;
  readonly clientId: string;
  readonly slot: number;
  readonly granteeKey: GrantKeyJson;
  readonly readPk: string;
  readonly payTo: string;
  readonly payToKind?: PayeeKind;
};

const grantKeyToJson = (key: GrantKey): GrantKeyJson =>
  key.arm === 'k1' ? { arm: 'k1', pk: pointToJson(key.pk), envelope: key.envelope } : { arm: 'v1', pk: pointToJson(key.pk) };

const grantKeyFromJson = (json: GrantKeyJson): GrantKey =>
  json.arm === 'k1' ? { arm: 'k1', pk: pointFromJson(json.pk), envelope: assertEnvelope(json.envelope ?? 0) } : { arm: 'v1', pk: pointFromJson(json.pk) };

export const writeGrantRequest = (request: GrantRequest): void =>
  writeFileSync(
    GRANT_REQUEST,
    JSON.stringify(
      { ...request, granteeKey: grantKeyToJson(request.granteeKey), readPk: hexOf(request.readPk), payTo: hexOf(request.payTo) } satisfies GrantRequestJson,
      null,
      2,
    ),
  );

export const readGrantRequest = (): GrantRequest => {
  const json: GrantRequestJson = JSON.parse(readFileSync(GRANT_REQUEST, 'utf8'));
  return {
    account: json.account,
    clientId: assertNormalisedClientId(json.clientId),
    slot: json.slot,
    granteeKey: grantKeyFromJson(json.granteeKey),
    readPk: fromHex(json.readPk, 32),
    payTo: fromHex(json.payTo, 32),
    payToKind: json.payToKind ?? 2,
  };
};

// What the owner returns (section 9.6): the grant, its scope and salt, and
// the viewing capability sealed to the agent's read key, base64url as `view`
// (section 8 item 3).
export type GrantResponse = { readonly grantId: Bytes32; readonly slot: number; readonly scope: GrantScope; readonly view: Uint8Array };
type GrantResponseJson = { readonly grantId: string; readonly slot: number; readonly scope: ScopeJson; readonly view: string };

export const writeGrantResponse = (response: GrantResponse): void =>
  writeFileSync(
    grantResponseFile(response.grantId),
    JSON.stringify(
      { grantId: hexOf(response.grantId), slot: response.slot, scope: scopeToJson(response.scope), view: Buffer.from(response.view).toString('base64url') } satisfies GrantResponseJson,
      null,
      2,
    ),
  );

export const readGrantResponse = (grantId: Bytes32): GrantResponse => {
  const json: GrantResponseJson = JSON.parse(readFileSync(grantResponseFile(grantId), 'utf8'));
  return { grantId: fromHex(json.grantId, 32), slot: json.slot, scope: scopeFromJson(json.scope), view: new Uint8Array(Buffer.from(json.view, 'base64url')) };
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

export type AgentSession = Awaited<ReturnType<typeof openAgent>>;

// The agent's session for its grant at `slot`.
export const openAgent = async (slot: number) => {
  let vault = readVault();
  const grantee = vaultGrantee(vault);
  const grantId = grantIdFor(fromHex(vault.account, 32), grantee.key, vault.clientId, slot);
  const response = readGrantResponse(grantId);
  if (hexOf(response.grantId) !== hexOf(grantId) || response.slot !== slot) throw new Error('the response is for another grant');
  const connection = await connect(vault.account, AGENT_FEE_SEED, AGENT_STORE);
  const { account, self, providers, readLedger } = connection;
  const issued: Issued = { clientId: vault.clientId, slot, scope: response.scope };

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

  // MIP-0012 section 6.5 under the delegated secret.
  const readCoins = async (): Promise<readonly DiscoveredCoin[]> =>
    walkInbox(await readLedger(), [viewSecret], self, await readAccountZswap(connection.address));

  // This incarnation's key in the vault. A vault written before incarnations
  // kept the figure by slot; it is adopted here, and the record's
  // spent_commit then confirms or refuses it.
  const key = `${hexOf(grantId)}@${(await record()).issuedAt}`;
  const legacy = String(slot);
  if (vault.spent[key] === undefined && vault.spent[legacy] !== undefined) {
    const { [legacy]: legacySpent, ...spentRest } = vault.spent;
    const { [legacy]: legacyPending, ...pendingRest } = vault.pending ?? {};
    vault = { ...vault, spent: { ...spentRest, [key]: legacySpent }, pending: legacyPending === undefined ? pendingRest : { ...pendingRest, [key]: legacyPending } };
    writeVault(vault);
  }
  const spent = (): bigint => BigInt(vault.spent[key] ?? '0');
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
    const composed = await withClaim(await payeeProviders(connection.wallet, payee), payee, sent, send);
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

  return { ...connection, grantee, grantId, payContract, unprovenContractSpend, scope: response.scope, spent, readCoins, spendShielded, proveShieldedSpend, submitProved };
};
