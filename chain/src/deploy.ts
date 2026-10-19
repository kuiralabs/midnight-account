// Deploying the owner's account, in waves, born on an owner device key
// (MIP-0013 section 3), JubJub (v1) or secp256k1 (k1), with a fresh X25519
// account encryption key (MIP-0012 section 6.4).
//
// The whole roster's verifier keys (73,806 bytes) do not fit one transaction:
// a single deploy is refused by the fee computation before a transaction
// exists ("exceeded block limit in transaction fee computation"), as the
// grants draft section 6.7 measured. So the deploy carries the two deposits
// and the eight circuits of the born arm, and every other circuit's key goes
// in by a maintenance update under the authority the deploy registers, which
// the last update retires.
//
// The deploy follows midnight-js's own submitDeployTx step for step (build the
// constructor's state, compose, prove, balance, submit, store the private
// state and the authority's key); the one difference is that the state it
// deploys declares only the first wave's entry points.
//
// The address is fixed before submission, so the owner's records and the
// authority's key are stored first: a deploy that lands while the run dies is
// completed by the next, never orphaned.

import { randomBytes } from 'node:crypto';
import { createUnprovenDeployTx, findDeployedContract, submitTx } from '@midnight-ntwrk/midnight-js-contracts';
import { sampleSigningKey } from '@midnight-ntwrk/midnight-js-protocol/compact-runtime';
import { ContractDeploy, ContractState, Intent, Transaction } from '@midnight-ntwrk/midnight-js-protocol/ledger';
import { SucceedEntirely } from '@midnight-ntwrk/midnight-js-types';
import { type Arm, type Point, accountEncryptionKeyPair, bootCommitmentPreimage, fromHex, hexOf, k1PublicKey, k1SecretKey, sha256, v1PublicKey, v1SecretKey } from '@kuiralabs/midnight-account';
import { ACCOUNT_CIRCUITS, type AccountCircuitId, EMPTY_PRIVATE_STATE, compiledAccount } from './account.ts';
import { connectOver } from './connect.ts';
import type { AccountContext } from './context.ts';
import { insertMissingVerifierKeys } from './maintenance.ts';
import type { OwnerRecord, OwnerStore } from './ownerStore.ts';
import { type AccountProviders, type FeeWallet, PRIVATE_STATE_ID, type PrivateStateLocation, accountProviders } from './providers.ts';
import { openSessionOver } from './session.ts';

// How long the deploy transaction stays valid: after it, a deploy that has not landed never will.
export const DEPLOY_TTL_MS = 60 * 60 * 1000;

// A margin over the deploy transaction's validity before a deploy that has
// not landed is taken as one that never will.
const UNLANDED_MARGIN_MS = 5 * 60 * 1000;

// The deposits and the born arm's eight circuits: the first wave, as the
// grants draft section 6.7 deploys it.
const ARM_SUFFIX = { v1: 'jubjub', k1: 'k256' } as const satisfies Record<Arm, string>;
const BORN_ARM_OPERATIONS = [
  'activate_initial_device',
  'add_device',
  'remove_device',
  'rotate_enc_key',
  'append_inbox',
  'withdraw_unshielded',
  'withdraw_shielded',
  'withdraw_shielded_to_contract',
] as const;
const firstWave = (arm: Arm): readonly AccountCircuitId[] => [
  'deposit_unshielded',
  'deposit_shielded',
  ...BORN_ARM_OPERATIONS.map((operation): AccountCircuitId => `${operation}_with_${ARM_SUFFIX[arm]}`),
];

// The boot device, with its secret as the owner's records store it: a
// decimal JubJub scalar on v1, 32 bytes of hex on k1.
export type BootDevice = { readonly arm: Arm; readonly sk: string; readonly pk: Point };

export const freshBootDevice = (arm: Arm): BootDevice => {
  if (arm === 'v1') {
    const sk = v1SecretKey();
    return { arm, sk: sk.toString(), pk: v1PublicKey(sk) };
  }
  const sk = k1SecretKey();
  return { arm, sk: hexOf(sk), pk: k1PublicKey(sk) };
};

// The boot device of a secret the application already holds (one derived
// from a wallet's seed, say), in the records' form.
export const bootDeviceOf = (arm: Arm, sk: string): BootDevice =>
  arm === 'v1' ? { arm, sk, pk: v1PublicKey(BigInt(sk)) } : { arm, sk, pk: k1PublicKey(fromHex(sk, 32)) };

export class AccountOnRecordError extends Error {}

// Deploys the account born on `device`'s arm, paid by the providers' wallet,
// and returns its address once every verifier key is on chain and the
// maintenance authority is retired. A store that already holds an account is
// refused: a deploy never replaces an account's keys.
export const deployAccount = async (context: AccountContext, providers: AccountProviders, store: OwnerStore, device: BootDevice): Promise<string> => {
  if (store.readOwner() !== undefined) throw new AccountOnRecordError('the owner store already holds an account: deploy another account into a store of its own');

  const bootSalt = new Uint8Array(randomBytes(32));
  const boot = sha256(bootCommitmentPreimage(device.arm, bootSalt, device.pk));
  const encryption = accountEncryptionKeyPair();

  // The constructor's state, with every entry point, and the maintenance
  // authority's key.
  const constructed = await createUnprovenDeployTx(providers, {
    compiledContract: compiledAccount,
    args: [boot, encryption.public],
    signingKey: sampleSigningKey(),
    initialPrivateState: EMPTY_PRIVATE_STATE,
  });
  const full = ContractState.deserialize(constructed.public.initialContractState.serialize());

  const circuits = firstWave(device.arm);
  const wave = new ContractState();
  wave.data = full.data;
  wave.maintenanceAuthority = full.maintenanceAuthority;
  wave.balance = full.balance;
  for (const circuit of circuits) {
    const operation = full.operation(circuit);
    if (operation === undefined) throw new Error(`the constructor built no entry point ${circuit}`);
    wave.setOperation(circuit, operation);
  }

  const deploy = new ContractDeploy(wave);
  const address = deploy.address;
  const intent = Intent.new(new Date(context.clock().getTime() + DEPLOY_TTL_MS)).addDeploy(deploy);
  const unprovenTx = Transaction.fromParts(context.network.networkId, undefined, undefined, intent);

  const record: OwnerRecord = { contractAddress: address, deviceArm: device.arm, deviceSk: device.sk, bootSalt: hexOf(bootSalt), encryptionSecret: hexOf(encryption.secret) };
  store.writeOwner(record);
  providers.privateStateProvider.setContractAddress(address);
  await providers.privateStateProvider.set(PRIVATE_STATE_ID, constructed.private.initialPrivateState);
  await providers.privateStateProvider.setSigningKey(address, constructed.private.signingKey);

  const startedAt = performance.now();
  const deployed = await submitTx(providers, { unprovenTx });
  if (deployed.status !== SucceedEntirely) throw new Error(`the deploy did not succeed entirely: ${deployed.status}`);
  context.progress({ kind: 'deployed', address, circuits: circuits.length, seconds: (performance.now() - startedAt) / 1000, blockHeight: Number(deployed.blockHeight) });

  await completeDeploy(context, providers, address);
  return address;
};

// Inserts the missing keys and retires the maintenance authority with the
// last of them (the grants draft section 6.7 MUST), then checks that every
// entry point on chain holds the key this build compiled and that no
// authority remains. Safe to run again.
export const completeDeploy = async (context: AccountContext, providers: AccountProviders, address: string): Promise<void> => {
  for (const batch of await insertMissingVerifierKeys(context, providers, address, ACCOUNT_CIRCUITS, { retireAuthority: true })) {
    context.progress({ kind: 'verifier-keys-inserted', keys: batch.circuits.length, bytes: batch.bytes, seconds: batch.seconds, isAuthorityRetired: batch.retiredAuthority });
  }
  await findDeployedContract(providers, { compiledContract: compiledAccount, contractAddress: address, privateStateId: PRIVATE_STATE_ID });
  const state = await providers.publicDataProvider.queryContractState(address);
  const authority = state?.maintenanceAuthority;
  if (authority === undefined || authority.committee.length !== 0) throw new Error('the maintenance authority was not retired');
  context.progress({ kind: 'deploy-complete', circuits: ACCOUNT_CIRCUITS.length, authorityCounter: authority.counter });
};

// What to do with records whose account is not on chain: its deploy may
// still land while its transaction is valid, and never will after that.
export type UnlandedDeploy = { readonly kind: 'may-still-land'; readonly until: Date } | { readonly kind: 'never-landed' };

export const unlandedDeploy = (recordedAtMs: number, nowMs: number): UnlandedDeploy => {
  const until = recordedAtMs + DEPLOY_TTL_MS + UNLANDED_MARGIN_MS;
  return nowMs < until ? { kind: 'may-still-land', until: new Date(until) } : { kind: 'never-landed' };
};

export class DeployInFlightError extends Error {
  readonly address: string;
  readonly until: Date;

  constructor(address: string, until: Date) {
    super(`a deploy of ${address} was started and has not landed; its transaction can land until ${until.toISOString()}. Run again after that, or sooner if it lands.`);
    this.address = address;
    this.until = until;
  }
}

export type DeployOutcome = {
  readonly address: string;
  // An account whose deploy had stopped part way was completed, not a new one deployed.
  readonly resumed: boolean;
  // The boot device was activated by this run.
  readonly activated: boolean;
  // Where the records of an earlier deploy that never landed were moved to.
  readonly setAside?: string;
};

// The owner's account ready for its commands: deployed on `device`, paid by
// `wallet`, with its boot device activated.
//
// Safe to run again: an account whose deploy stopped part way is completed,
// one already complete is only activated if it was not, and the records of a
// deploy that never reached the chain are set aside (never deleted) once it
// no longer can.
export const deployOwnerAccount = async (context: AccountContext, wallet: FeeWallet, store: OwnerStore, location: PrivateStateLocation, device: BootDevice): Promise<DeployOutcome> => {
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
  const providers = accountProviders(context, watched, location);

  let address: string | undefined;
  let isResumed = false;
  let keptAt: string | undefined;
  const recorded = store.readOwner();
  if (recorded !== undefined) {
    if ((await providers.publicDataProvider.queryContractState(recorded.contractAddress)) === null) {
      const writtenAt = store.ownerWrittenAt() ?? context.clock();
      const unlanded = unlandedDeploy(writtenAt.getTime(), context.clock().getTime());
      if (unlanded.kind === 'may-still-land') throw new DeployInFlightError(recorded.contractAddress, unlanded.until);
      keptAt = store.setAsideOwner();
    } else {
      providers.privateStateProvider.setContractAddress(recorded.contractAddress);
      await completeDeploy(context, providers, recorded.contractAddress);
      address = recorded.contractAddress;
      isResumed = true;
    }
  }
  if (address === undefined) {
    try {
      address = await deployAccount(context, providers, store, device);
    } catch (error) {
      // Nothing was submitted, so the records deployAccount wrote name an
      // account that can never exist: out of the way at once, not in an hour.
      if (!wasSubmitted && store.readOwner() !== undefined) store.setAsideOwner();
      throw error;
    }
  }

  const session = await openSessionOver(await connectOver(context, address, watched, location, async () => {}), store);
  const isActivated = (await session.readLedger()).device_count === 0n;
  if (isActivated) await session.calls.activate(session.bootSalt);
  return { address, resumed: isResumed, activated: isActivated, ...(keptAt === undefined ? {} : { setAside: keptAt }) };
};
