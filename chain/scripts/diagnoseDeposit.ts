// Diagnoses why the node refuses a deposit (Custom error 231,
// FeeCalculationError::OutsideTimeToDismiss): builds the deposit through
// midnight-js's own pipeline (unproven, proven, balanced by the wallet) and
// asks the ledger for its cost with the time-to-dismiss rule enforced, which
// reports the measured time against the allowance for the transaction's size.
// Nothing is submitted.

import { createUnprovenCallTx } from '@midnight-ntwrk/midnight-js-contracts';
import { LedgerParameters } from '@midnight-ntwrk/midnight-js-protocol/ledger';
import { unwrapV9 } from '@midnight-ntwrk/midnight-js-types';
import { compiledAccount } from '../src/account.ts';
import { queryIndexer } from '../src/indexer.ts';
import { PRIVATE_STATE_ID } from '../src/providers.ts';
import { openSession } from '../app/seedWallets.ts';
import { NIGHT } from '../src/account.ts';


const session = await openSession();
try {
  const { providers } = session;
  const unproven = await createUnprovenCallTx(providers, {
    compiledContract: compiledAccount,
    contractAddress: session.address,
    circuitId: 'deposit_unshielded',
    args: [NIGHT, 1_000_000n],
    privateStateId: PRIVATE_STATE_ID,
  });
  // The parameters the node applies: the indexer serves each block's.
  const data = await queryIndexer<{ readonly block: { readonly height: number; readonly ledgerParameters: string } }>(session.context.network, '{ block { height ledgerParameters } }');
  const onChain = LedgerParameters.deserialize(Buffer.from(data.block.ledgerParameters, 'hex'));
  const initial = LedgerParameters.initialParameters();
  console.log(`on-chain parameters at block ${data.block.height} equal the initial ones: ${Buffer.from(onChain.serialize()).equals(Buffer.from(initial.serialize()))}`);
  console.log(onChain.toString(true).slice(0, 2500));
  const proven = await providers.proofProvider.proveTx({ version: 'v9', tx: unproven.private.unprovenTx });
  const balanced = unwrapV9(await providers.walletProvider.balanceTx(proven), 'balanceTx');
  console.log(`balanced transaction: ${balanced.serialize().length} bytes`);
  for (const [label, params] of [['initial', initial], ['on-chain', onChain]] as const) {
    console.log(`${label} cost, not enforcing:`, JSON.stringify(balanced.cost(params, false), (_, v) => (typeof v === 'bigint' ? String(v) : v)));
    try {
      balanced.cost(params, true);
      console.log(`${label} cost with time to dismiss enforced: accepted`);
    } catch (error) {
      console.log(`${label} cost with time to dismiss enforced:`, error instanceof Error ? error.message : error);
    }
  }
} finally {
  await session.close();
}
