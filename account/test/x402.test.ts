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
  type PaymentGrant,
  type PaymentRequirements,
  SHIELDED_COIN_PAYMENT,
  X402_VERSION,
  authorisePayment,
  coinMeetsRequirements,
  encodePaymentPayload,
  encodePaymentRequired,
  encodeSettleResponse,
  k1PublicKey,
  k1SecretKey,
  originHash,
  paymentGrantId,
  paymentPayload,
  paymentPayloadFrom,
  paymentRequiredFrom,
  settleResponseFrom,
  v1PublicKey,
  v1SecretKey,
  verifyPaymentAuthorisation,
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
const ACCOUNT = fresh();
const COMMITMENT = fresh();
const RESOURCE = '/game/ab/move?dir=e';
const v1Sk = v1SecretKey();
const v1Grant: PaymentGrant = { account: ACCOUNT, key: { arm: 'v1', pk: v1PublicKey(v1Sk) }, originHash: originHash('rdns:io.github.kuiralabs'), slot: 3 };
const k1Sk = k1SecretKey();
const k1Grant: PaymentGrant = { account: ACCOUNT, key: { arm: 'k1', pk: k1PublicKey(k1Sk), envelope: 0 }, originHash: originHash('rdns:io.github.kuiralabs'), slot: 0 };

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

  it("round-trips through its header, the coin opening, the grant and its key's authorisation included, on both arms", () => {
    for (const [grant, sk] of [[v1Grant, v1Sk], [k1Grant, k1Sk]] as const) {
      const payment = paymentPayload(resource, requirements, { transaction, coin, grant, signature: authorisePayment(sk, grant, COMMITMENT, RESOURCE) });
      assert.deepEqual(paymentPayloadFrom(encodePaymentPayload(payment)), payment);
    }
  });

  it('is refused without a transaction hash, or with a coin that is not one', () => {
    const header = (payload: unknown) => asHeader({ x402Version: 2, resource, accepted: requirements, payload });
    assert.throws(() => paymentPayloadFrom(header({ transaction: 'abc', coin: { nonce: 'ab'.repeat(32), color: NIGHT, value: '1' } })), /not a transaction hash/);
    assert.throws(() => paymentPayloadFrom(header({ transaction, coin: { nonce: 'ab', color: NIGHT, value: '1' } })), /64 hex characters/);
    assert.throws(() => paymentPayloadFrom(header({ transaction, coin: { nonce: 'ab'.repeat(32), color: NIGHT, value: '1' } })), /grant is not an object/);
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

describe("a payment's authorisation by its grant key", () => {
  it('verifies for the grant key, the commitment and the resource it was made for, on both arms', () => {
    for (const [grant, sk] of [[v1Grant, v1Sk], [k1Grant, k1Sk]] as const) {
      assert.equal(verifyPaymentAuthorisation(grant, COMMITMENT, RESOURCE, authorisePayment(sk, grant, COMMITMENT, RESOURCE)), true, grant.key.arm);
    }
  });

  it('is refused for another coin, another resource, or signed by another key', () => {
    const signature = authorisePayment(v1Sk, v1Grant, COMMITMENT, RESOURCE);
    assert.equal(verifyPaymentAuthorisation(v1Grant, fresh(), RESOURCE, signature), false, 'another coin');
    assert.equal(verifyPaymentAuthorisation(v1Grant, COMMITMENT, '/game/cd/move?dir=e', signature), false, 'another resource: another run');
    const stranger = v1SecretKey();
    assert.equal(verifyPaymentAuthorisation(v1Grant, COMMITMENT, RESOURCE, authorisePayment(stranger, v1Grant, COMMITMENT, RESOURCE)), false, "another key over the agent's grant");
    assert.equal(verifyPaymentAuthorisation(k1Grant, COMMITMENT, RESOURCE, signature), false, 'a v1 signature for a k1 grant');
  });

  it("names the grant whose id the paying transaction publishes", () => {
    assert.equal(paymentGrantId(v1Grant).length, 32);
    assert.notDeepEqual(paymentGrantId(v1Grant), paymentGrantId({ ...v1Grant, slot: 4 }));
  });
});
