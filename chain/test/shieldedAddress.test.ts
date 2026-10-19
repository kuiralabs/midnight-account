// A shielded address as wallets write it, read back as the coin key and the
// encryption key a payment needs: the merchant's address round-trips to the
// keys its seed derives, and an address for another network is refused.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MidnightBech32m, ShieldedAddress, ShieldedCoinPublicKey, ShieldedEncryptionPublicKey } from '@midnightntwrk/wallet-sdk/address-format';
import { fromHex, hexOf } from '@kuiralabs/midnight-account';
import { parseShieldedAddress } from '../src/addresses.ts';
import { ZswapSecretKeys } from '@midnight-ntwrk/midnight-js-protocol/ledger';
import { getShieldedSeed } from '@midnight-ntwrk/testkit-js';

const NETWORK_ID = 'undeployed';
// A local network's third genesis seed, whose shielded keys are derived as its wallet derives them (the Zswap role of account 0, key 0).
const MERCHANT_SEED = '0000000000000000000000000000000000000000000000000000000000000003';
const shieldedAddressOf = (walletSeed: string) => {
  const keys = ZswapSecretKeys.fromSeed(getShieldedSeed(walletSeed));
  return { coinPublicKey: fromHex(keys.coinPublicKey, 32), encryptionPublicKey: keys.encryptionPublicKey };
};

const merchant = shieldedAddressOf(MERCHANT_SEED);
const written = (networkId: string): string =>
  MidnightBech32m.encode(networkId, new ShieldedAddress(ShieldedCoinPublicKey.fromHexString(hexOf(merchant.coinPublicKey)), ShieldedEncryptionPublicKey.fromHexString(merchant.encryptionPublicKey))).asString();

describe('a shielded address', () => {
  it('reads as the coin key and the encryption key its seed derives', () => {
    const parsed = parseShieldedAddress(written(NETWORK_ID), NETWORK_ID);
    assert.equal(hexOf(parsed.coinPublicKey), hexOf(merchant.coinPublicKey));
    assert.equal(parsed.encryptionPublicKey, merchant.encryptionPublicKey);
  });

  it("is read though it is longer than bech32m's default limit of 90 characters, whichever @scure/base an application installs", () => {
    const address = written(NETWORK_ID);
    assert.ok(address.length > 90);
    assert.equal(hexOf(parseShieldedAddress(address, NETWORK_ID).coinPublicKey), hexOf(merchant.coinPublicKey));
  });

  it('is read on mainnet, which names no network in its prefix', () => {
    assert.equal(parseShieldedAddress(written('mainnet'), 'mainnet').encryptionPublicKey, merchant.encryptionPublicKey);
  });

  it('is refused for another network', () => {
    assert.throws(() => parseShieldedAddress(written('preprod'), NETWORK_ID));
  });

  it('is refused when it is not one', () => {
    assert.throws(() => parseShieldedAddress('mn_addr_undeployed1qqqqqqqq', NETWORK_ID));
    assert.throws(() => parseShieldedAddress('nowhere', NETWORK_ID));
  });
});
