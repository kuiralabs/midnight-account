// The seller's check of an x402 shielded coin payment (the library's x402
// scheme): the coin the buyer opened, sent to the seller's coin public key,
// is among the outputs of the transaction the buyer named, a transaction that
// landed. It reads the indexer only; that each coin pays for one request, and
// how old a payment may be, are the seller's to keep.

import { type Bytes32, type ShieldedCoinProof } from '@kuiralabs/midnight-account';
import type { Network } from './context.ts';
import { transactionLandedAt, transactionOutputs, userCoinCommitment } from './coins.ts';

export type PaidCoin = { readonly commitment: string; readonly landedAt: Date };

// The paid coin's commitment and when its transaction landed, when that
// transaction created it for `coinPublicKey`; undefined when it did not
// (another coin, another key, a transaction not on chain or failed, or one
// that created it for a contract).
export const paidCoin = async (network: Network, proof: ShieldedCoinProof, coinPublicKey: Bytes32): Promise<PaidCoin | undefined> => {
  const commitment = userCoinCommitment(proof.coin, coinPublicKey);
  const [outputs, landedAt] = await Promise.all([transactionOutputs(network, proof.transaction), transactionLandedAt(network, proof.transaction)]);
  const output = outputs.get(commitment);
  if (output === undefined || output.contract !== undefined || landedAt === undefined) return undefined;
  return { commitment, landedAt };
};
