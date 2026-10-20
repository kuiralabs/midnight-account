// x402 version 2 for a shielded coin payment on Midnight: the seller's 402
// terms, the buyer's payment and the seller's answer each round-trip through
// their header, an `accepts` entry of another scheme is passed by, a header
// that is not this scheme's is refused, and a coin meets terms only in their
// token and at their amount or more.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  EXACT_SCHEME,
  type PaymentRequirements,
  SHIELDED_COIN_PAYMENT,
  X402_VERSION,
  coinMeetsRequirements,
  encodePaymentPayload,
  encodePaymentRequired,
  encodeSettleResponse,
  paymentPayload,
  paymentPayloadFrom,
  paymentRequiredFrom,
  settleResponseFrom,
  x402Network,
} from '../src/index.ts';

const NIGHT = '00'.repeat(32);
const fresh = (): Uint8Array => new Uint8Array(randomBytes(32));
const requirements: PaymentRequirements = {
  scheme: EXACT_SCHEME,
  network: x402Network('undeployed'),
  asset: NIGHT,
  amount: '1000',
  payTo: 'mn_shield-addr_undeployed1example',
  maxTimeoutSeconds: 600,
  extra: SHIELDED_COIN_PAYMENT,
};
const resource = { url: '/game/:id/move', description: 'one step', mimeType: 'application/json' };
const asHeader = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64');

describe("a seller's 402 terms", () => {
  it('round-trip through their header', () => {
    const required = { x402Version: X402_VERSION, resource, accepts: [requirements] } as const;
    assert.deepEqual(paymentRequiredFrom(encodePaymentRequired(required)), required);
  });

  it("keep only the entries this scheme pays, so an Arc seller's are passed by", () => {
    const arc = { scheme: 'exact', network: 'eip155:5042002', asset: '0x3600', amount: '1000', payTo: '0xabc', maxTimeoutSeconds: 604800, extra: { name: 'GatewayWalletBatched', version: '1' } };
    assert.deepEqual(paymentRequiredFrom(asHeader({ x402Version: 2, resource, accepts: [arc, requirements] })).accepts, [requirements]);
  });

  it('are refused when not base64 JSON, of another x402 version, or malformed', () => {
    assert.throws(() => paymentRequiredFrom('not base64 json'), /not base64 JSON/);
    assert.throws(() => paymentRequiredFrom(asHeader({ x402Version: 1, resource, accepts: [] })), /x402Version is not 2/);
    assert.throws(() => paymentRequiredFrom(asHeader({ x402Version: 2, resource, accepts: [{ ...requirements, amount: '-1' }] })), /amount is not a whole number/);
    assert.throws(() => paymentRequiredFrom(asHeader({ x402Version: 2, resource, accepts: [{ ...requirements, asset: 'night' }] })), /asset is not a token color/);
  });
});

describe("a buyer's payment", () => {
  const coin = { nonce: fresh(), color: new Uint8Array(32), value: 1000n };
  const transaction = 'ab'.repeat(32);

  it('round-trips through its header, the coin opening included', () => {
    const payment = paymentPayload(resource, requirements, { transaction, coin });
    assert.deepEqual(paymentPayloadFrom(encodePaymentPayload(payment)), payment);
  });

  it('is refused without a transaction hash, or with a coin that is not one', () => {
    const header = (payload: unknown) => asHeader({ x402Version: 2, resource, accepted: requirements, payload });
    assert.throws(() => paymentPayloadFrom(header({ transaction: 'abc', coin: { nonce: 'ab'.repeat(32), color: NIGHT, value: '1' } })), /not a transaction hash/);
    assert.throws(() => paymentPayloadFrom(header({ transaction, coin: { nonce: 'ab', color: NIGHT, value: '1' } })), /64 hex characters/);
    assert.throws(() => paymentPayloadFrom(asHeader({ x402Version: 2, resource, accepted: { ...requirements, extra: { name: 'GatewayWalletBatched', version: '1' } }, payload: {} })), /not a shielded coin payment/);
    assert.throws(() => paymentPayloadFrom(header({ transaction, coin: { nonce: 'ab'.repeat(32), color: NIGHT, value: (1n << 128n).toString() } })), /below 2\^128/);
  });

  it("meets terms only in their token and at their amount or more", () => {
    assert.equal(coinMeetsRequirements(coin, requirements), true);
    assert.equal(coinMeetsRequirements({ ...coin, value: 5000n }, requirements), true);
    assert.equal(coinMeetsRequirements({ ...coin, value: 999n }, requirements), false);
    assert.equal(coinMeetsRequirements({ ...coin, color: fresh() }, requirements), false);
  });
});

describe("a seller's answer", () => {
  it('round-trips through its header, with or without a reason', () => {
    for (const response of [
      { success: true, transaction: 'ab'.repeat(32), network: x402Network('undeployed') },
      { success: false, transaction: 'ab'.repeat(32), network: x402Network('undeployed'), errorReason: 'coin_already_used' },
    ]) {
      assert.deepEqual(settleResponseFrom(encodeSettleResponse(response)), response);
    }
  });
});
