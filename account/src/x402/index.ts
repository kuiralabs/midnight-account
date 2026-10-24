// x402 version 2 for a payment made on Midnight: a seller answers a request
// it has not been paid for with 402 and its terms, the buyer pays and retries
// with its payment, and the seller answers with the outcome, each as base64
// JSON in a header. The scheme is `exact`, as Arc's sellers use, but what
// proves the payment differs: Arc's buyer signs an authorisation that Circle's
// facilitator settles, and Midnight has no facilitator. Here the buyer pays on
// chain first, a shielded coin to the seller's coin key, and proves it with
// the transaction, the coin's opening, and its grant key's authorisation
// (authorisation.ts), which the seller checks against the transaction and
// accepts once (the SDK's reader does the check).
// This is this repository's proposal for an x402 scheme on Midnight.

import { base64Of, fromBase64, fromHex, hexOf, littleEndian, littleEndianBytes, utf8Bytes, utf8Text } from '../crypto/bytes.ts';
import type { SealedCoin } from '../account/inbox.ts';
import { pointElement, pointFromWire } from '../crypto/wire.ts';
import { assertEnvelope } from '../grants/envelope.ts';
import type { GrantKey } from '../grants/recipes.ts';
import type { PaymentGrant, PaymentSignature } from './authorisation.ts';

export * from './authorisation.ts';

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

// The proof of a payment: the transaction that made it, the opening of the
// coin it created for the seller, the grant it was made under, and that
// grant key's authorisation of it.
export type ShieldedCoinProof = { readonly transaction: string; readonly coin: SealedCoin; readonly grant: PaymentGrant; readonly signature: PaymentSignature };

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

const encodeHeader = (value: Json): string => base64Of(utf8Bytes(JSON.stringify(value)));

export const encodePaymentRequired = (required: PaymentRequired): string => encodeHeader(required);
export const encodeSettleResponse = (response: SettleResponse): string => encodeHeader(response);

const decodeHeader = (header: string): Json => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8Text(fromBase64(header)));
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
  payload: proof,
});

const COORDINATE_BYTES = 32;
const scalarHex = (value: bigint): string => hexOf(littleEndianBytes(value, COORDINATE_BYTES));

const grantToJson = ({ account, key, originHash, slot }: PaymentGrant) => ({
  account: hexOf(account),
  arm: key.arm,
  pk: hexOf(pointElement(key.pk)),
  ...(key.arm === 'k1' ? { envelope: key.envelope } : {}),
  originHash: hexOf(originHash),
  slot,
});

const signatureToJson = (signature: PaymentSignature) =>
  signature.arm === 'v1'
    ? { arm: 'v1', sigR: hexOf(pointElement(signature.sigR)), s: scalarHex(signature.s), grindNonce: signature.grindNonce.toString() }
    : { arm: 'k1', r: scalarHex(signature.r), s: scalarHex(signature.s) };

export const encodePaymentPayload = (payment: PaymentPayload): string => {
  const { transaction, coin, grant, signature } = payment.payload;
  return encodeHeader({ ...payment, payload: { transaction, coin: coinToJson(coin), grant: grantToJson(grant), signature: signatureToJson(signature) } });
};

const SLOT_LIMIT = 0x100;
const POINT_HEX = /^[0-9a-f]{128}$/;
const GRIND_NONCE = /^(0|[1-9][0-9]*)$/;

const armFrom = (value: unknown): GrantKey['arm'] => {
  if (value !== 'v1' && value !== 'k1') throw invalid('arm is not v1 or k1');
  return value;
};

const grantFrom = (value: unknown): PaymentGrant => {
  if (!isObject(value)) throw invalid('grant is not an object');
  const [account, pk, originHash] = [text(value, 'account'), text(value, 'pk'), text(value, 'originHash')];
  const arm = armFrom(value['arm']);
  const slot = value['slot'];
  if (!HEX_32.test(account) || !HEX_32.test(originHash)) throw invalid("the grant's account and originHash are 64 hex characters");
  if (!POINT_HEX.test(pk)) throw invalid("the grant's key is 128 hex characters");
  if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 0 || slot >= SLOT_LIMIT) throw invalid("the grant's slot is not a byte");
  const point = pointFromWire(arm, pk);
  const key: GrantKey = arm === 'k1' ? { arm, pk: point, envelope: assertEnvelope(Number(value['envelope'] ?? 0)) } : { arm, pk: point };
  return { account: fromHex(account, 32), key, originHash: fromHex(originHash, 32), slot };
};

const scalarFrom = (value: Json, key: string): bigint => {
  const hex = text(value, key);
  if (!HEX_32.test(hex)) throw invalid(`the signature's ${key} is 64 hex characters`);
  return littleEndian(fromHex(hex, 32));
};

const signatureFrom = (value: unknown): PaymentSignature => {
  if (!isObject(value)) throw invalid('signature is not an object');
  const arm = armFrom(value['arm']);
  if (arm === 'k1') return { arm, r: scalarFrom(value, 'r'), s: scalarFrom(value, 's') };
  const [sigR, grindNonce] = [text(value, 'sigR'), text(value, 'grindNonce')];
  if (!POINT_HEX.test(sigR)) throw invalid("the signature's sigR is 128 hex characters");
  if (!GRIND_NONCE.test(grindNonce)) throw invalid("the signature's grindNonce is not a whole number");
  return { arm, sigR: pointFromWire('v1', sigR), s: scalarFrom(value, 's'), grindNonce: BigInt(grindNonce) };
};

export const paymentPayloadFrom = (header: string): PaymentPayload => {
  const value = decodeVersioned(header);
  const accepted = requirementsFrom(value['accepted']);
  if (accepted === undefined) throw invalid('accepted is not a shielded coin payment');
  const payload = value['payload'];
  if (!isObject(payload)) throw invalid('payload is not an object');
  const transaction = text(payload, 'transaction');
  if (!TRANSACTION.test(transaction)) throw invalid('transaction is not a transaction hash');
  return {
    x402Version: X402_VERSION,
    resource: resourceFrom(value['resource']),
    accepted,
    payload: { transaction, coin: coinFrom(payload['coin']), grant: grantFrom(payload['grant']), signature: signatureFrom(payload['signature']) },
  };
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

