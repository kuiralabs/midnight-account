// The owner's side of the account for a program that drives it with a wallet
// of its own (another wallet's command line, say): deploy the account, and run
// the owner's commands, with that wallet paying. It is the one module such a
// caller imports, so the rest of this package can change underneath it.
//
// The caller sets, before importing this module:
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
// and leaves BENCH_PROFILE unset: it would put the records in a subdirectory
// of MIDNIGHT_ACCOUNT_STATE_DIR, under stores of another name (src/profile.ts).
// and runs with the working directory where the private-state stores should
// live (they are LevelDB directories under it).

import { existsSync, renameSync, statSync } from 'node:fs';
import type { Arm } from '@kuiralabs/midnight-account';
import { type Out, runOwner } from './cli/owner.ts';
import { completeDeploy } from './scripts/completeDeploy.ts';
import { DEPLOY_TTL_MS, bootDeviceOf, deployAccount } from './scripts/deploy.ts';
import { artefactFailureIn } from './src/artefacts.ts';
import { connectOver } from './src/connect.ts';
import { depositShielded } from './src/deposit.ts';
import { OWNER_PATHS, stateFile } from './src/profile.ts';
import { type FeeWallet, accountProviders } from './src/providers.ts';
import { OWNER_RECORD, openSessionOver, readOwner } from './src/session.ts';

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

// A margin over the deploy transaction's validity before a deploy that has
// not landed is taken as one that never will.
const UNLANDED_MARGIN_MS = 5 * 60 * 1000;

// The account the records name, if any.
export const accountOnRecord = (): { readonly address: string; readonly arm: Arm } | undefined => {
  if (!existsSync(OWNER_RECORD)) return undefined;
  const owner = readOwner();
  return { address: owner.contractAddress, arm: owner.deviceArm ?? 'v1' };
};

// What to do with a record whose account is not on chain: its deploy may
// still land while its transaction is valid, and never will after that.
export type UnlandedDeploy = { readonly kind: 'may-still-land'; readonly until: Date } | { readonly kind: 'never-landed' };

export const unlandedDeploy = (recordedAtMs: number, nowMs: number): UnlandedDeploy => {
  const until = recordedAtMs + DEPLOY_TTL_MS + UNLANDED_MARGIN_MS;
  return nowMs < until ? { kind: 'may-still-land', until: new Date(until) } : { kind: 'never-landed' };
};

// Moves a record whose deploy never landed out of the way, keeping its keys.
const setAside = (): string => {
  const kept = stateFile(`owner.unlanded-${Date.now()}.json`);
  renameSync(OWNER_RECORD, kept);
  return kept.pathname;
};

export type DeployOutcome = {
  readonly address: string;
  /** An account whose deploy had stopped part way was completed, not a new one deployed. */
  readonly resumed: boolean;
  /** The boot device was activated by this run. */
  readonly activated: boolean;
  /** Where the record of an earlier deploy that never landed was moved to. */
  readonly setAside?: string;
};

// Deploys the owner's account on the k1 arm, paid by `wallet`, and activates
// its boot device, so the account is ready for its owner's commands. On a
// device secret the caller brings (32 bytes of hex), or a fresh one.
//
// Safe to run again: an account whose deploy stopped part way is completed,
// one already complete is only activated if it was not, and the record of a
// deploy that never reached the chain is moved aside (never deleted) once it
// no longer can.
export const deployOver = (wallet: FeeWallet, deviceSk?: string): Promise<DeployOutcome> => reportingArtefactFailure(() => deploy(wallet, deviceSk));

const deploy = async (wallet: FeeWallet, deviceSk?: string): Promise<DeployOutcome> => {
  // Whether the deploy transaction was ever handed to the wallet to submit:
  // when it was not, a failed deploy left nothing that can land.
  let wasSubmitted = false;
  const watched: FeeWallet = {
    supportedEras: wallet.supportedEras,
    getCoinPublicKey: () => wallet.getCoinPublicKey(),
    getEncryptionPublicKey: () => wallet.getEncryptionPublicKey(),
    balanceTx: (...args) => wallet.balanceTx(...args),
    submitTx: (...args) => {
      wasSubmitted = true;
      return wallet.submitTx(...args);
    },
  };
  const providers = accountProviders(watched, OWNER_PATHS);

  let address: string | undefined;
  let isResumed = false;
  let keptAt: string | undefined;
  const recorded = accountOnRecord();
  if (recorded !== undefined) {
    if ((await providers.publicDataProvider.queryContractState(recorded.address)) === null) {
      const unlanded = unlandedDeploy(statSync(OWNER_RECORD).mtimeMs, Date.now());
      if (unlanded.kind === 'may-still-land') {
        throw new Error(`a deploy of ${recorded.address} was started and has not landed; its transaction can land until ${unlanded.until.toISOString()}. Run again after that, or sooner if it lands.`);
      }
      keptAt = setAside();
    } else {
      providers.privateStateProvider.setContractAddress(recorded.address);
      await completeDeploy(providers, recorded.address);
      address = recorded.address;
      isResumed = true;
    }
  }
  if (address === undefined) {
    try {
      address = await deployAccount(providers, 'k1', deviceSk === undefined ? undefined : bootDeviceOf('k1', deviceSk));
    } catch (error) {
      // Nothing was submitted, so the record deployAccount wrote names an
      // account that can never exist: out of the way at once, not in an hour.
      if (!wasSubmitted && existsSync(OWNER_RECORD)) setAside();
      throw error;
    }
  }

  const session = await openSessionOver(await connectOver(address, watched, OWNER_PATHS, async () => {}));
  const isActivated = (await session.readLedger()).device_count === 0n;
  if (isActivated) await session.calls.activate(session.bootSalt);
  return { address, resumed: isResumed, activated: isActivated, ...(keptAt === undefined ? {} : { setAside: keptAt }) };
};

// Runs one of the owner's commands (cli/owner.ts) with `wallet` paying, and
// returns its exit code. The result goes to `out`; progress is logged.
export const runOwnerOver = async (wallet: FeeWallet, argv: readonly string[], out: Out): Promise<number> =>
  runOwner(argv, async () => openSessionOver(await connectOver(readOwner().contractAddress, wallet, OWNER_PATHS, async () => {})), out);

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
  const { contractAddress } = readOwner();
  const connection = await connectOver(contractAddress, wallet, OWNER_PATHS, async () => {});
  const { result } = await depositShielded(connection, value);
  return { address: contractAddress, value: value.toString(), txHash: result.public.txHash, blockHeight: Number(result.public.blockHeight) };
};
