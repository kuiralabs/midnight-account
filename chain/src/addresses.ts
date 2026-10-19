// Shielded addresses as wallets write them (`mn_shield-addr_<network>1…`).

import type { EncPublicKey } from '@midnight-ntwrk/midnight-js-protocol/ledger';
import { type Bytes32, fromHex } from '@kuiralabs/midnight-account';
import { MidnightBech32m, ShieldedAddress as Bech32ShieldedAddress } from '@midnightntwrk/wallet-sdk/address-format';

// A shielded address: the coin public key a coin is owned by, and the
// encryption public key its output is encrypted to so the recipient's wallet
// finds it. A payment to anyone but the payer's own wallet needs both.
export type ShieldedAddress = { readonly coinPublicKey: Bytes32; readonly encryptionPublicKey: EncPublicKey };

// The address, for a payment on `networkId`; an address for another network is refused.
export const parseShieldedAddress = (address: string, networkId: string): ShieldedAddress => {
  const decoded = MidnightBech32m.parse(address).decode(Bech32ShieldedAddress, networkId);
  return { coinPublicKey: fromHex(decoded.coinPublicKeyString(), 32), encryptionPublicKey: decoded.encryptionPublicKeyString() };
};
