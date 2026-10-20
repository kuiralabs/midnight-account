// x402 version 2 for a payment made on Midnight: a seller answers a request
// it has not been paid for with 402 and its terms, the buyer pays and retries
// with its payment, and the seller answers with the outcome, each as base64
// JSON in a header. The scheme is `exact`, as Arc's sellers use, but what
// proves the payment differs: Arc's buyer signs an authorisation that Circle's
// facilitator settles, and Midnight has no facilitator. Here the buyer pays on
// chain first, a shielded coin to the seller's coin key, and proves it with
// the transaction and the coin's opening, which the seller checks against the
// transaction's outputs and accepts once (the SDK's reader does the check).
// This is this repository's proposal for an x402 scheme on Midnight.

import { fromHex, hexOf } from '../crypto/bytes.ts';
import type { SealedCoin } from '../account/inbox.ts';

export const X402_VERSION = 2;
export const EXACT_SCHEME = 'exact';
// What `extra` names, so a buyer knows how this `exact` payment is proved.
export const SHIELDED_COIN_PAYMENT = { name: 'midnight-shielded-coin', version: '1' } as const;

// The three headers, as x402 version 2 names them (HTTP reads them case-insensitively).
export const X402_HEADERS = { required: 'PAYMENT-REQUIRED', payment: 'PAYMENT-SIGNATURE', response: 'PAYMENT-RESPONSE' } as const;

// A Midnight network as x402 names networks: a namespace and the chain's own id.
export const x402Network = (networkId: string): string => `midnight:${networkId}`;

// What a seller asks for one request: `amount` of `asset` (a token color, as
// 64 hex characters) paid to `payTo` (a shielded address).
export type PaymentRequirements = {
  readonly scheme: typeof EXACT_SCHEME;
  readonly network: string;
  readonly asset: string;
  readonly amount: string;
  readonly payTo: string;
  readonly maxTimeoutSeconds: number;
  readonly extra: typeof SHIELDED_COIN_PAYMENT;
};

export type Resource = { readonly url: string; readonly description?: string; readonly mimeType?: string };

export type PaymentRequired = {
  readonly x402Version: typeof X402_VERSION;
  readonly error?: string;
  readonly resource: Resource;
  readonly accepts: readonly PaymentRequirements[];
};

// The proof of a payment: the transaction that made it and the opening of
// the coin it created for the seller.
export type ShieldedCoinProof = { readonly transaction: string; readonly coin: SealedCoin };

export type PaymentPayload = {
  readonly x402Version: typeof X402_VERSION;
  readonly resource: Resource;
  readonly accepted: PaymentRequirements;
  readonly payload: ShieldedCoinProof;
};

export type SettleResponse = {
  readonly success: boolean;
  readonly transaction: string;
  readonly network: string;
  readonly errorReason?: string;
};

// ── Headers ────────────────────────────────────────────────────────────────

const TRANSACTION = /^[0-9a-f]{64}$/;
const HEX_32 = /^[0-9a-f]{64}$/;
const AMOUNT = /^(0|[1-9][0-9]*)$/;
// A coin's value and a price are Uint<128> on the ledger.
const MAX_AMOUNT = (1n << 128n) - 1n;
const isAmount = (text: string): boolean => AMOUNT.test(text) && BigInt(text) <= MAX_AMOUNT;

const invalid = (what: string): Error => new Error(`invalid_payment: ${what}`);

type Json = Readonly<Record<string, unknown>>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (object: Json, key: string): string => {
  const value = object[key];
  if (typeof value !== 'string') throw invalid(`${key} is not text`);
  return value;
};

const encodeHeader = (value: Json): string => Buffer.from(JSON.stringify(value)).toString('base64');

export const encodePaymentRequired = (required: PaymentRequired): string => encodeHeader(required);
export const encodeSettleResponse = (response: SettleResponse): string => encodeHeader(response);

const decodeHeader = (header: string): Json => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
  } catch {
    throw invalid('the header is not base64 JSON');
  }
  if (!isObject(parsed)) throw invalid('the header is not an object');
  return parsed;
};

// The terms and the payment name their x402 version; the seller's answer does not.
const decodeVersioned = (header: string): Json => {
  const value = decodeHeader(header);
  if (value['x402Version'] !== X402_VERSION) throw invalid(`x402Version is not ${X402_VERSION}`);
  return value;
};

const resourceFrom = (value: unknown): Resource => {
  if (!isObject(value)) throw invalid('resource is not an object');
  return { url: text(value, 'url'), ...(typeof value['description'] === 'string' ? { description: value['description'] } : {}), ...(typeof value['mimeType'] === 'string' ? { mimeType: value['mimeType'] } : {}) };
};

// Requirements this scheme can pay; any other entry of `accepts` is passed by.
const requirementsFrom = (value: unknown): PaymentRequirements | undefined => {
  if (!isObject(value) || value['scheme'] !== EXACT_SCHEME) return undefined;
  const extra = value['extra'];
  if (!isObject(extra) || extra['name'] !== SHIELDED_COIN_PAYMENT.name || extra['version'] !== SHIELDED_COIN_PAYMENT.version) return undefined;
  const asset = text(value, 'asset');
  const amount = text(value, 'amount');
  const timeout = value['maxTimeoutSeconds'];
  if (!HEX_32.test(asset)) throw invalid('asset is not a token color');
  if (!isAmount(amount)) throw invalid('amount is not a whole number below 2^128');
  if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout <= 0) throw invalid('maxTimeoutSeconds is not a positive whole number');
  return { scheme: EXACT_SCHEME, network: text(value, 'network'), asset, amount, payTo: text(value, 'payTo'), maxTimeoutSeconds: timeout, extra: SHIELDED_COIN_PAYMENT };
};

// A seller's 402 terms. `accepts` keeps only the entries this scheme pays.
export const paymentRequiredFrom = (header: string): PaymentRequired => {
  const value = decodeVersioned(header);
  const accepts = value['accepts'];
  if (!Array.isArray(accepts)) throw invalid('accepts is not a list');
  return {
    x402Version: X402_VERSION,
    ...(typeof value['error'] === 'string' ? { error: value['error'] } : {}),
    resource: resourceFrom(value['resource']),
    accepts: accepts.map(requirementsFrom).filter((entry): entry is PaymentRequirements => entry !== undefined),
  };
};

const coinToJson = (coin: SealedCoin) => ({ nonce: hexOf(coin.nonce), color: hexOf(coin.color), value: coin.value.toString() });

const coinFrom = (value: unknown): SealedCoin => {
  if (!isObject(value)) throw invalid('coin is not an object');
  const [nonce, color, amount] = [text(value, 'nonce'), text(value, 'color'), text(value, 'value')];
  if (!HEX_32.test(nonce) || !HEX_32.test(color)) throw invalid("the coin's nonce and color are 64 hex characters");
  if (!isAmount(amount)) throw invalid("the coin's value is not a whole number below 2^128");
  return { nonce: fromHex(nonce, 32), color: fromHex(color, 32), value: BigInt(amount) };
};

// The buyer's payment for `accepted`, proved by `proof`.
export const paymentPayload = (resource: Resource, accepted: PaymentRequirements, proof: ShieldedCoinProof): PaymentPayload => ({
  x402Version: X402_VERSION,
  resource,
  accepted,
  payload: { transaction: proof.transaction, coin: proof.coin },
});

export const encodePaymentPayload = (payment: PaymentPayload): string =>
  encodeHeader({ ...payment, payload: { transaction: payment.payload.transaction, coin: coinToJson(payment.payload.coin) } });

export const paymentPayloadFrom = (header: string): PaymentPayload => {
  const value = decodeVersioned(header);
  const accepted = requirementsFrom(value['accepted']);
  if (accepted === undefined) throw invalid('accepted is not a shielded coin payment');
  const payload = value['payload'];
  if (!isObject(payload)) throw invalid('payload is not an object');
  const transaction = text(payload, 'transaction');
  if (!TRANSACTION.test(transaction)) throw invalid('transaction is not a transaction hash');
  return { x402Version: X402_VERSION, resource: resourceFrom(value['resource']), accepted, payload: { transaction, coin: coinFrom(payload['coin']) } };
};

export const settleResponseFrom = (header: string): SettleResponse => {
  const value = decodeHeader(header);
  if (typeof value['success'] !== 'boolean') throw invalid('success is not a boolean');
  return {
    success: value['success'],
    transaction: text(value, 'transaction'),
    network: text(value, 'network'),
    ...(typeof value['errorReason'] === 'string' ? { errorReason: value['errorReason'] } : {}),
  };
};

// The coin a payment must create, as the seller checks it: of `asset`, worth
// at least `amount`.
export const coinMeetsRequirements = (coin: SealedCoin, requirements: PaymentRequirements): boolean =>
  hexOf(coin.color) === requirements.asset && coin.value >= BigInt(requirements.amount);

