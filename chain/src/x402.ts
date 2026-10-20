// The seller's check of an x402 shielded coin payment (the library's x402
// scheme): the coin the buyer opened, sent to the seller's coin public key,
// is among the outputs of the transaction the buyer named, a transaction that
// landed; that transaction spent the grant the buyer names (the grant id, a
// hash only that grant gives, is in its public transcript); and that grant's
// key authorised the payment for this resource. The coin's opening alone
// proves nothing, since every reader of the account can compute it. It reads
// the indexer only; that each coin pays for one request, and how old a
// payment may be, are the seller's to keep.

import { type Bytes32, type ShieldedCoinProof, fromHex, hexOf, paymentGrantId, verifyPaymentAuthorisation } from '@kuiralabs/midnight-account';
import type { Network } from './context.ts';
import { transactionLandedAt, transactionOutputs, transactionRaw, userCoinCommitment } from './coins.ts';

export type PaidCoin = { readonly commitment: string; readonly landedAt: Date };

// Whether `bytes` appear, byte-aligned, in the hex `raw`.
const containsBytes = (raw: string, bytes: Uint8Array): boolean => {
  const needle = hexOf(bytes);
  for (let at = raw.indexOf(needle); at !== -1; at = raw.indexOf(needle, at + 1)) if (at % 2 === 0) return true;
  return false;
};

// The paid coin's commitment and when its transaction landed, when all of
// the above hold for `resource`; undefined when any does not.
export const paidCoin = async (network: Network, proof: ShieldedCoinProof, coinPublicKey: Bytes32, resource: string): Promise<PaidCoin | undefined> => {
  const commitment = userCoinCommitment(proof.coin, coinPublicKey);
  if (!verifyPaymentAuthorisation(proof.grant, fromHex(commitment, 32), resource, proof.signature)) return undefined;
  const [outputs, landedAt, raw] = await Promise.all([
    transactionOutputs(network, proof.transaction),
    transactionLandedAt(network, proof.transaction),
    transactionRaw(network, proof.transaction),
  ]);
  const output = outputs.get(commitment);
  if (output === undefined || output.contract !== undefined || landedAt === undefined || raw === undefined) return undefined;
  if (!containsBytes(raw, paymentGrantId(proof.grant))) return undefined;
  return { commitment, landedAt };
};
