// The owner's side of the account for a program that drives it with a wallet
// of its own (another wallet's command line, say): deploy the account, and run
// the owner's commands, with that wallet paying. It is part of this
// repository's application side, run from a checkout, and not published: the
// one module such a caller imports, until it calls the SDK in its own process.
//
// The caller sets, before importing this module (app/profile.ts and
// app/localnet.ts read them):
//   MIDNIGHT_ACCOUNT_STATE_DIR         a directory of its own for the account's records
//   MIDNIGHT_ACCOUNT_NODE_URL          the node, http(s)
//   MIDNIGHT_ACCOUNT_INDEXER_URL       the indexer's GraphQL endpoint, http(s)
//   MIDNIGHT_ACCOUNT_PROOF_SERVER_URL  the proof server, http(s)
//   MIDNIGHT_ACCOUNT_ARTEFACTS_DIR     a directory to cache the proving artefacts in, each
//                                      fetched as it is first needed and checked against this
//                                      package's manifest; required when running from the
//                                      published package, which carries none (src/artefacts.ts)
//   MIDNIGHT_ACCOUNT_ARTEFACTS_SOURCE  optional: where they are fetched from, this build's
//                                      release by default
// It leaves BENCH_PROFILE unset, which would put the records in a
// subdirectory of MIDNIGHT_ACCOUNT_STATE_DIR under stores of another name, and
// runs with the working directory where the private-state stores should live
// (one LevelDB directory under it).

import type { Arm } from '@kuiralabs/midnight-account';
import { OWNER_KEYS, OWNER_LOCATION, OWNER_STORE, benchContext, ownerDevice } from './app/profile.ts';
import { type Out, runOwner } from './cli/owner.ts';
import { artefactFailureIn } from './src/artefacts.ts';
import { connectOver } from './src/connect.ts';
import { type DeployOutcome, deployOwnerAccount } from './src/deploy.ts';
import { depositShielded } from './src/deposit.ts';
import { freshOwnerDevice, ownerDeviceFromSecret } from './src/device.ts';
import type { FeeWallet } from './src/providers.ts';
import { openSessionOver, ownerRecordOf } from './src/session.ts';

export { type DeployOutcome, type UnlandedDeploy, unlandedDeploy } from './src/deploy.ts';

// Bumped when what this module offers or expects changes in a way a caller must know.
export const DRIVER_VERSION = 4;

// Runs `run`, throwing what failed when a proving artefact could not be
// fetched, rather than what midnight-js makes of it (src/artefacts.ts).
const reportingArtefactFailure = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    throw artefactFailureIn(error);
  }
};

// The account the records name, if any.
export const accountOnRecord = (): { readonly address: string; readonly arm: Arm } | undefined => {
  const owner = OWNER_STORE.readOwner();
  return owner === undefined ? undefined : { address: owner.contractAddress, arm: ownerDevice().arm };
};

// Deploys the owner's account on the k1 arm, paid by `wallet`, and activates
// its boot device, so the account is ready for its owner's commands. On a
// device secret the caller brings (32 bytes of hex), or a fresh one, kept
// beside the records before the deploy is submitted. An account already on
// record keeps its own device, and the secret brought is then not read. Safe
// to run again (src/deploy.ts).
export const deployOver = (wallet: FeeWallet, deviceSk?: string): Promise<DeployOutcome> =>
  reportingArtefactFailure(() =>
    deployOwnerAccount(benchContext(), wallet, OWNER_STORE, OWNER_LOCATION, () => OWNER_KEYS.read() ?? OWNER_KEYS.keep(deviceSk === undefined ? freshOwnerDevice('k1') : ownerDeviceFromSecret('k1', deviceSk))),
  );

// Runs one of the owner's commands (cli/owner.ts) with `wallet` paying, and
// returns its exit code. The result goes to `out`; progress is logged.
export const runOwnerOver = async (wallet: FeeWallet, argv: readonly string[], out: Out): Promise<number> =>
  runOwner(argv, async () => openSessionOver(await connectOver(benchContext(), ownerRecordOf(OWNER_STORE).contractAddress, wallet, OWNER_LOCATION, async () => {}), OWNER_STORE, ownerDevice()), out);

export type DepositOutcome = {
  readonly address: string;
  /** The deposited value, in the smallest unit, as decimal text. */
  readonly value: string;
  readonly txHash: string;
  readonly blockHeight: number;
};

// Deposits `value` of shielded Night into the account on record, taken from
// `wallet`'s shielded coins along with the fee. Anyone may deposit, so this
// signs nothing with the owner's key.
export const depositOver = (wallet: FeeWallet, value: bigint): Promise<DepositOutcome> => reportingArtefactFailure(() => deposit(wallet, value));

const deposit = async (wallet: FeeWallet, value: bigint): Promise<DepositOutcome> => {
  const { contractAddress } = ownerRecordOf(OWNER_STORE);
  const connection = await connectOver(benchContext(), contractAddress, wallet, OWNER_LOCATION, async () => {});
  const { result } = await depositShielded(connection, value);
  return { address: contractAddress, value: value.toString(), txHash: result.public.txHash, blockHeight: Number(result.public.blockHeight) };
};
