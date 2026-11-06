// Two contracts in one transaction: a payer's shielded send to a payee
// contract, and the payee's claim of that coin (MIP-0012 section 6.3; grants
// draft section 6.5 on building the payee's claim).
//
// The ledger pairs every coin a contract receives with that contract's claim
// in the same segment. A guaranteed transcript counts as segment 0, and a
// fallible one as its intent's segment; outputs count as their offer's
// segment. The partition into guaranteed and fallible is the ledger's own
// (`partitionTranscripts`), made per call against the time-to-dismiss budget:
// a small call lands guaranteed, and a large one, such as a grant twin,
// entirely fallible.
//
// midnight-js 5 builds and partitions each call on its own. Its scoped
// transactions batch calls to one contract only: a scope caches one
// contract's state and refuses a second address
// (`ScopedTransactionIdentityMismatchError`). It also builds a receive as a
// deposit: the claim in an intent of its own, plus an output creating the
// coin, for the depositor's wallet to fund. So the claim is built here from
// the payee's call data, and placed in the payer's own intent, in the section
// the payee's output landed in. The payee's intent and offer are
// dropped: the payer's send already creates the coin. Placed any other way,
// the node refuses the transaction as malformed
// (`EffectsCheck(CommitmentsNeqClaimedShieldedReceives)`).

import { createUnprovenCallTx, submitTx } from '@midnight-ntwrk/midnight-js-contracts';
import { ContractCallPrototype, communicationCommitmentRandomness } from '@midnightntwrk/ledger-v9';
import { type UnprovenTx, encodeContractKeyLocation, hashVerifierKey } from '@midnight-ntwrk/midnight-js-types';
import { type SealedCoin, fromHex, sealInboxEntry } from '@kuiralabs/midnight-account';
import { compiledContract } from './build.ts';

const { ledger } = compiledContract;
import { type AccountCircuitId, EMPTY_PRIVATE_STATE, compiledAccount } from './account.ts';
import { contractCoinCommitment } from './coins.ts';
import { classifying } from './errors.ts';
import type { AccountContext } from './context.ts';
import { contractStateAt, privateStatesOf, unprovenTransactionOf, unprovenTxOf } from './midnightJs.ts';
import { type AccountProviders, type FeeWallet, PRIVATE_STATE_ID, type PrivateStateLocation, accountProviders } from './providers.ts';

const CLAIM_CIRCUIT = 'deposit_shielded';

// A call as midnight-js built it, its transaction as midnight-js hands one over.
export type UnprovenCall = { readonly circuitId: AccountCircuitId; readonly unprovenTx: UnprovenTx };

// Providers for the payee's call, over the payer's wallet. The claim reads no
// private state, so the payee's store (its own, never the payer's) starts, and
// stays, empty.
export const payeeProviders = async (context: AccountContext, wallet: FeeWallet, payee: string, location: PrivateStateLocation): Promise<AccountProviders> => {
  const providers = accountProviders(context, wallet, location);
  await privateStatesOf(providers.privateStateProvider, payee).set(PRIVATE_STATE_ID, EMPTY_PRIVATE_STATE);
  return providers;
};

// The payer's call with the payee's claim beside it: `deposit_shielded` of
// exactly the coin the payer's call creates, its InboxEntry sealed to the
// payee's enc_key.
export const withClaim = async (providers: AccountProviders, payee: string, coin: SealedCoin, send: UnprovenCall): Promise<UnprovenCall[]> => {
  const state = await contractStateAt(providers.publicDataProvider, payee);
  if (state === null) throw new Error(`no contract at ${payee}`);
  const entry = sealInboxEntry(ledger(state.data).enc_key, coin);
  const deposit = await createUnprovenCallTx(providers, {
    compiledContract: compiledAccount,
    contractAddress: payee,
    circuitId: CLAIM_CIRCUIT,
    args: [coin, entry],
    privateStateId: PRIVATE_STATE_ID,
  });
  const [claimCall] = deposit.calls;
  if (claimCall === undefined || deposit.calls.length !== 1) throw new Error('the claim is not one call');
  const [claimGuaranteed, claimFallible] = claimCall.public.partitionedTranscript;
  if (claimGuaranteed === undefined || claimFallible !== undefined) throw new Error('the claim did not land wholly guaranteed');

  const sendTx = unprovenTransactionOf(send.unprovenTx);
  const intents = sendTx.intents;
  const only = intents === undefined || intents.size !== 1 ? undefined : [...intents][0];
  if (only === undefined) throw new Error('the payer call is not one intent');
  const [segment, intent] = only;
  // The claim goes in the section of the payee's output: segment 0 when it
  // is in the guaranteed offer, the intent's segment when it is in that
  // segment's fallible offer.
  const commitment = contractCoinCommitment(coin, fromHex(payee, 32));
  const isIn = (offer: { readonly outputs: readonly { readonly commitment: string }[] } | undefined): boolean =>
    offer?.outputs.some((output) => output.commitment === commitment) ?? false;
  const isGuaranteedOutput = isIn(sendTx.guaranteedOffer);
  const isSendFallible = isIn(sendTx.fallibleOffer?.get(segment));
  if (isGuaranteedOutput === isSendFallible) throw new Error('the payer call does not create exactly one output for the payee');

  const op = state.operation(CLAIM_CIRCUIT);
  if (op?.verifierKey === undefined) throw new Error(`the payee has no verifier key for ${CLAIM_CIRCUIT}`);
  const claim = new ContractCallPrototype(
    claimCall.contractAddress,
    CLAIM_CIRCUIT,
    op,
    isSendFallible ? undefined : claimGuaranteed,
    isSendFallible ? claimGuaranteed : undefined,
    claimCall.private.privateTranscriptOutputs,
    claimCall.private.input,
    claimCall.private.output,
    communicationCommitmentRandomness(),
    encodeContractKeyLocation({ contractAddress: payee, circuitId: CLAIM_CIRCUIT, verifierKeyHash: hashVerifierKey(op.verifierKey) }),
  );
  sendTx.intents = new Map([[segment, intent.addCall(claim)]]);
  const composed = unprovenTxOf(sendTx);
  return [{ ...send, unprovenTx: composed }, { circuitId: CLAIM_CIRCUIT, unprovenTx: composed }];
};

// Proves, balances and submits the composed transaction.
export const submitComposed = async (providers: AccountProviders, calls: readonly UnprovenCall[]) => {
  const [first] = calls;
  if (first === undefined) throw new Error('nothing to compose');
  return classifying(() => submitTx(providers, { unprovenTx: first.unprovenTx, circuitId: calls.map((call) => call.circuitId) }));
};
