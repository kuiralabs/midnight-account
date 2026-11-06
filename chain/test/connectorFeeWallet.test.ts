// A fee wallet over a wallet's connector API: its keys are the wallet's
// shielded keys, what it balances and submits crosses as hex, and a refusal
// from the wallet (mn serve's, say) reaches the caller as the wallet said it.
// A real balance and submit are run on chain through mn serve.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hexOf } from '@kuiralabs/midnight-account';
import { CostModel, Intent, Transaction } from '@midnightntwrk/ledger-v9';
import { type ConnectorFeeApi, feeWalletOver } from '../src/feeWallet.ts';
import { finalizedTxOf, unboundTxOf } from '../src/midnightJs.ts';

const COIN_KEY = 'c0'.repeat(32);
const ENCRYPTION_KEY = 'e0'.repeat(32);
const NETWORK_ID = 'undeployed';
const AN_HOUR_MS = 3_600_000;

// A transaction with nothing in it, proved: no circuit runs, so the proving
// provider is never asked, and the ledger still serializes and identifies it.
const notAsked = async (): Promise<never> => {
  throw new Error('an empty transaction asks no proof');
};
const unbound = await Transaction.fromParts(NETWORK_ID, undefined, undefined, Intent.new(new Date(Date.now() + AN_HOUR_MS))).prove(
  { check: notAsked, prove: notAsked, lookupKey: notAsked },
  CostModel.initialCostModel(),
);
const finalized = unbound.bind();

const connector = (overrides: Partial<ConnectorFeeApi> = {}): ConnectorFeeApi & { readonly sent: string[] } => {
  const sent: string[] = [];
  return {
    sent,
    getShieldedAddresses: async () => ({ shieldedCoinPublicKey: COIN_KEY, shieldedEncryptionPublicKey: ENCRYPTION_KEY }),
    balanceUnsealedTransaction: async (tx) => {
      sent.push(tx);
      throw Object.assign(new Error('Rejected: the transaction spends the wallet\'s own funds'), { code: 'Rejected' });
    },
    submitTransaction: async (tx) => void sent.push(tx),
    ...overrides,
  };
};

describe('a fee wallet over a connector', () => {
  it("names the wallet's shielded keys", async () => {
    const wallet = await feeWalletOver(connector());
    assert.equal(wallet.getCoinPublicKey(), COIN_KEY);
    assert.equal(wallet.getEncryptionPublicKey(), ENCRYPTION_KEY);
    assert.ok(wallet.supportedEras.includes('v9'));
  });

  it("sends what it balances as hex, and passes the wallet's refusal on unchanged", async () => {
    const api = connector();
    const wallet = await feeWalletOver(api);
    await assert.rejects(wallet.balanceTx(unboundTxOf(unbound)), /Rejected: the transaction spends the wallet's own funds/);
    assert.deepEqual(api.sent, [hexOf(unbound.serialize())]);
  });

  it('submits as hex, and returns the transaction id', async () => {
    const api = connector();
    const wallet = await feeWalletOver(api);
    assert.equal(await wallet.submitTx(finalizedTxOf(finalized)), finalized.identifiers()[0]);
    assert.deepEqual(api.sent, [hexOf(finalized.serialize())]);
  });

  it("passes on a refused submission", async () => {
    const wallet = await feeWalletOver(connector({ submitTransaction: async () => { throw new Error('Disconnected: the wallet has not synced past the fork'); } }));
    await assert.rejects(wallet.submitTx(finalizedTxOf(finalized)), /Disconnected/);
  });
});
