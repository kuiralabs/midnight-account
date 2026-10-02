// Deploys the account to the localnet in waves, paid by the genesis wallet,
// born on a fresh owner device key (MIP-0013 section 3), JubJub (v1) or
// secp256k1 (k1), with a fresh X25519 account encryption key (MIP-0012
// section 6.4).
//
//   node scripts/deploy.ts [v1 | k1]
//
// The whole roster's verifier keys (73,806 bytes) do not fit one transaction:
// a single deploy is refused by the fee computation before a transaction
// exists ("exceeded block limit in transaction fee computation"), as the
// grants draft section 6.7 measured. So the deploy carries the two deposits
// and the eight circuits of the born arm, and every other circuit's key goes
// in by a maintenance update under the authority the deploy registers.
//
// The deploy follows midnight-js's own submitDeployTx step for step (build the
// constructor's state, compose, prove, balance, submit, store the private
// state and the authority's key); the one difference is that the state it
// deploys declares only the first wave's entry points.
//
// The owner's key material is written to the profile's owner.json (src/profile.ts).

import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { createUnprovenDeployTx, submitTx } from '@midnight-ntwrk/midnight-js-contracts';
import { getNetworkId } from '@midnight-ntwrk/midnight-js-network-id';
import { sampleSigningKey } from '@midnight-ntwrk/midnight-js-protocol/compact-runtime';
import { ContractDeploy, ContractState, Intent, Transaction } from '@midnight-ntwrk/midnight-js-protocol/ledger';
import { SucceedEntirely } from '@midnight-ntwrk/midnight-js-types';
import { MidnightWalletProvider, createDefaultTestLogger } from '@midnight-ntwrk/testkit-js';
import { type Arm, ARMS, type Point, accountEncryptionKeyPair, bootCommitmentPreimage, hexOf, k1PublicKey, k1SecretKey, sha256, v1PublicKey, v1SecretKey } from '@kuiralabs/midnight-account';
import { type AccountCircuitId, EMPTY_PRIVATE_STATE, compiledAccount } from '../src/account.ts';
import { GENESIS_SEED, LOCALNET } from '../src/localnet.ts';
import { PRIVATE_STATE_ID, accountProviders } from '../src/providers.ts';
import { OWNER_PATHS, ensureStateDir } from '../src/profile.ts';
import { OWNER_RECORD, type OwnerRecord } from '../src/session.ts';
import { completeDeploy } from './completeDeploy.ts';

const TTL_MS = 60 * 60 * 1000;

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

const armArgument = process.argv[2] ?? 'v1';
const arm = ARMS.find((candidate) => candidate === armArgument);
if (arm === undefined) throw new Error(`usage: node scripts/deploy.ts [${ARMS.join(' | ')}]`);
const FIRST_WAVE = firstWave(arm);
// A fresh boot device key, with its secret as the owner record stores it.
const freshDevice = (bornOn: Arm): { readonly sk: string; readonly pk: Point } => {
  if (bornOn === 'v1') {
    const sk = v1SecretKey();
    return { sk: sk.toString(), pk: v1PublicKey(sk) };
  }
  const sk = k1SecretKey();
  return { sk: hexOf(sk), pk: k1PublicKey(sk) };
};

// A deploy never replaces an account's keys: each account has its own profile.
if (existsSync(OWNER_RECORD)) throw new Error(`${OWNER_RECORD.pathname} exists: deploy another account under its own BENCH_PROFILE`);

const seconds = (since: number): string => `${((Date.now() - since) / 1000).toFixed(1)} s`;

const logger = createDefaultTestLogger();
const wallet = await MidnightWalletProvider.build(logger, LOCALNET, GENESIS_SEED);
await wallet.start(true);

try {
  const device = freshDevice(arm);
  const bootSalt = new Uint8Array(randomBytes(32));
  const boot = sha256(bootCommitmentPreimage(arm, bootSalt, device.pk));
  const encryption = accountEncryptionKeyPair();

  const providers = accountProviders(wallet, OWNER_PATHS);

  // The constructor's state, with every entry point, and the maintenance
  // authority's key.
  const constructed = await createUnprovenDeployTx(providers, {
    compiledContract: compiledAccount,
    args: [boot, encryption.public],
    signingKey: sampleSigningKey(),
    initialPrivateState: EMPTY_PRIVATE_STATE,
  });
  const full = ContractState.deserialize(constructed.public.initialContractState.serialize());

  const firstWave = new ContractState();
  firstWave.data = full.data;
  firstWave.maintenanceAuthority = full.maintenanceAuthority;
  firstWave.balance = full.balance;
  for (const circuit of FIRST_WAVE) {
    const operation = full.operation(circuit);
    if (operation === undefined) throw new Error(`the constructor built no entry point ${circuit}`);
    firstWave.setOperation(circuit, operation);
  }

  const deploy = new ContractDeploy(firstWave);
  const address = deploy.address;
  const unprovenTx = Transaction.fromParts(getNetworkId(), undefined, undefined, Intent.new(new Date(Date.now() + TTL_MS)).addDeploy(deploy));

  // The address is fixed before submission, so the owner's keys and the
  // authority's key are stored first: a deploy that lands while the script
  // dies is resumed by scripts/completeDeploy.ts, never orphaned.
  ensureStateDir();
  const record: OwnerRecord = { contractAddress: address, deviceArm: arm, deviceSk: device.sk, bootSalt: hexOf(bootSalt), encryptionSecret: hexOf(encryption.secret) };
  writeFileSync(OWNER_RECORD, JSON.stringify(record, null, 2), { mode: 0o600 });
  providers.privateStateProvider.setContractAddress(address);
  await providers.privateStateProvider.set(PRIVATE_STATE_ID, constructed.private.initialPrivateState);
  await providers.privateStateProvider.setSigningKey(address, constructed.private.signingKey);

  const startedAt = Date.now();
  const deployed = await submitTx(providers, { unprovenTx });
  if (deployed.status !== SucceedEntirely) throw new Error(`the deploy did not succeed entirely: ${deployed.status}`);
  console.log(`wave 1: deployed ${address} with ${FIRST_WAVE.length} circuits in ${seconds(startedAt)} (block ${deployed.blockHeight})`);

  // Every other circuit's key, by maintenance updates.
  await completeDeploy(providers, address);
} finally {
  await wallet.stop();
}
