// Deploys the account to the localnet in waves, paid by the genesis wallet,
// born on a fresh JubJub device key (MIP-0013 section 3) with a fresh X25519
// account encryption key (MIP-0012 section 6.4).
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
// The owner's key material is written to chain/.state/, git-ignored.

import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createUnprovenDeployTx, submitTx } from '@midnight-ntwrk/midnight-js-contracts';
import { getNetworkId } from '@midnight-ntwrk/midnight-js-network-id';
import { sampleSigningKey } from '@midnight-ntwrk/midnight-js-protocol/compact-runtime';
import { ContractDeploy, ContractState, Intent, Transaction } from '@midnight-ntwrk/midnight-js-protocol/ledger';
import { SucceedEntirely } from '@midnight-ntwrk/midnight-js-types';
import { MidnightWalletProvider, createDefaultTestLogger } from '@midnight-ntwrk/testkit-js';
import { bootCommitmentPreimage, hexOf, sha256, v1PublicKey, v1SecretKey } from '../../src/index.ts';
import { type AccountCircuitId, EMPTY_PRIVATE_STATE, compiledAccount } from '../src/account.ts';
import { GENESIS_SEED, LOCALNET } from '../src/localnet.ts';
import { PRIVATE_STATE_ID, accountProviders, completeDeploy } from './completeDeploy.ts';

const STATE_DIR = new URL('../.state/', import.meta.url);
const TTL_MS = 60 * 60 * 1000;

// The deposits and the born arm's eight circuits: the first wave, as the
// grants draft section 6.7 deploys it.
const FIRST_WAVE: readonly AccountCircuitId[] = [
  'deposit_unshielded',
  'deposit_shielded',
  'activate_initial_device_with_jubjub',
  'add_device_with_jubjub',
  'remove_device_with_jubjub',
  'rotate_enc_key_with_jubjub',
  'append_inbox_with_jubjub',
  'withdraw_unshielded_with_jubjub',
  'withdraw_shielded_with_jubjub',
  'withdraw_shielded_to_contract_with_jubjub',
];

const seconds = (since: number): string => `${((Date.now() - since) / 1000).toFixed(1)} s`;

const logger = createDefaultTestLogger();
const wallet = await MidnightWalletProvider.build(logger, LOCALNET, GENESIS_SEED);
await wallet.start(true);

try {
  const deviceSk = v1SecretKey();
  const bootSalt = new Uint8Array(randomBytes(32));
  const boot = sha256(bootCommitmentPreimage('v1', bootSalt, v1PublicKey(deviceSk)));
  const encryption = generateKeyPairSync('x25519');
  const encKey = new Uint8Array(encryption.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32));

  const providers = accountProviders(wallet);

  // The constructor's state, with every entry point, and the maintenance
  // authority's key.
  const constructed = await createUnprovenDeployTx(providers, {
    compiledContract: compiledAccount,
    args: [boot, encKey],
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

  const startedAt = Date.now();
  const deployed = await submitTx(providers, { unprovenTx });
  if (deployed.status !== SucceedEntirely) throw new Error(`the deploy did not succeed entirely: ${deployed.status}`);
  providers.privateStateProvider.setContractAddress(address);
  await providers.privateStateProvider.set(PRIVATE_STATE_ID, constructed.private.initialPrivateState);
  await providers.privateStateProvider.setSigningKey(address, constructed.private.signingKey);
  console.log(`wave 1: deployed ${address} with ${FIRST_WAVE.length} circuits in ${seconds(startedAt)} (block ${deployed.blockHeight})`);

  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(
    new URL('owner.json', STATE_DIR),
    JSON.stringify(
      {
        contractAddress: address,
        deviceSk: deviceSk.toString(),
        bootSalt: hexOf(bootSalt),
        encryptionSecretKey: encryption.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('hex'),
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );

  // Every other circuit's key, by maintenance updates.
  await completeDeploy(providers, address);
} finally {
  await wallet.stop();
}
