// Shielded addresses as wallets write them (`mn_shield-addr_<network>1…`):
// bech32m, under the prefix `mn`, the type `shield-addr` and the network (none
// on mainnet), over the coin public key and the encryption public key, 32
// bytes each. The SDK reads them itself, through its own @scure/base with a
// length limit that fits them: the wallet SDK's parser takes bech32m's default
// limit of 90 characters, which a shielded address (135) is over in
// @scure/base 2.4.0, and which copy of @scure/base it gets depends on how an
// application's dependencies are installed.

import type { EncPublicKey } from '@midnight-ntwrk/midnight-js-protocol/ledger';
import { type Bytes32, hexOf } from '@kuiralabs/midnight-account';
import { bech32m } from '@scure/base';

// A shielded address: the coin public key a coin is owned by, and the
// encryption public key its output is encrypted to so the recipient's wallet
// finds it. A payment to anyone but the payer's own wallet needs both.
export type ShieldedAddress = { readonly coinPublicKey: Bytes32; readonly encryptionPublicKey: EncPublicKey };

const MIDNIGHT_PREFIX = 'mn';
const SHIELDED_TYPE = 'shield-addr';
const MAINNET = 'mainnet';
const KEY_BYTES = 32;
// Longer than any Midnight address, within what bech32m checks reliably.
const ADDRESS_LIMIT = 1023;

// The address, for a payment on `networkId`; an address for another network,
// or anything else, is refused.
export const parseShieldedAddress = (address: string, networkId: string): ShieldedAddress => {
  const { prefix, words } = bech32m.decode(address as `${string}1${string}`, ADDRESS_LIMIT);
  const [midnight, type, network = MAINNET, ...extra] = prefix.split('_');
  if (midnight !== MIDNIGHT_PREFIX || extra.length > 0) throw new Error(`not a Midnight address: its prefix is ${prefix}`);
  if (type !== SHIELDED_TYPE) throw new Error(`not a shielded address: it is a ${type} address`);
  if (network !== networkId) throw new Error(`a ${network} address, not a ${networkId} one`);
  const bytes = bech32m.fromWords(words);
  if (bytes.length !== 2 * KEY_BYTES) throw new Error(`a shielded address holds ${2 * KEY_BYTES} bytes, not ${bytes.length}`);
  return { coinPublicKey: bytes.slice(0, KEY_BYTES), encryptionPublicKey: hexOf(bytes.slice(KEY_BYTES)) };
};
