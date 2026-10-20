// The seller's check of an x402 shielded coin payment (the library's x402
// scheme): the coin the buyer opened, sent to the seller's coin public key,
// is among the outputs of the transaction the buyer named. It reads the
// indexer only; that each coin pays for one request is the seller's to keep.

import { type Bytes32, type ShieldedCoinProof } from '@kuiralabs/midnight-account';
import type { Network } from './context.ts';
import { transactionOutputs, userCoinCommitment } from './coins.ts';

// The paid coin's commitment, when the transaction created it for
// `coinPublicKey`; undefined when it did not (another coin, another key, a
// transaction not on chain, or one that created it for a contract).
export const paidCoinCommitment = async (network: Network, proof: ShieldedCoinProof, coinPublicKey: Bytes32): Promise<string | undefined> => {
  const commitment = userCoinCommitment(proof.coin, coinPublicKey);
  const output = (await transactionOutputs(network, proof.transaction)).get(commitment);
  return output === undefined || output.contract !== undefined ? undefined : commitment;
};
