// A shielded address as wallets write it, read back as the coin key and the
// encryption key a payment needs: the merchant's address round-trips to the
// keys its seed derives, and an address for another network is refused.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MidnightBech32m, ShieldedAddress, ShieldedCoinPublicKey, ShieldedEncryptionPublicKey } from '@midnightntwrk/wallet-sdk/address-format';
import { hexOf } from '@kuiralabs/midnight-account';
import { parseShieldedAddress } from '../src/addresses.ts';
import { MERCHANT_SEED, NETWORK_ID } from '../app/localnet.ts';
import { shieldedAddressOf } from '../app/seedWallets.ts';

const merchant = shieldedAddressOf(MERCHANT_SEED);
const written = (networkId: string): string =>
  MidnightBech32m.encode(networkId, new ShieldedAddress(ShieldedCoinPublicKey.fromHexString(hexOf(merchant.coinPublicKey)), ShieldedEncryptionPublicKey.fromHexString(merchant.encryptionPublicKey))).asString();

describe('a shielded address', () => {
  it('reads as the coin key and the encryption key its seed derives', () => {
    const parsed = parseShieldedAddress(written(NETWORK_ID), NETWORK_ID);
    assert.equal(hexOf(parsed.coinPublicKey), hexOf(merchant.coinPublicKey));
    assert.equal(parsed.encryptionPublicKey, merchant.encryptionPublicKey);
  });

  it('is refused for another network', () => {
    assert.throws(() => parseShieldedAddress(written('preprod'), NETWORK_ID));
  });

  it('is refused when it is not one', () => {
    assert.throws(() => parseShieldedAddress('mn_addr_undeployed1qqqqqqqq', NETWORK_ID));
  });
});
