// The owner's session on the account recorded in the profile's owner.json:
// the wallet that pays the owner's fees (the genesis wallet, unless the caller
// brings a connection over another), the owner's own private-state store, and
// the owner's key material. The device's use counter and the coin store are
// not kept anywhere: both are recovered from chain.

import { readFileSync, writeFileSync } from 'node:fs';
import { type Arm, type Bytes32, type SealedCoin, fromHex, hexOf, sealInboxEntry, x25519KeyPair, x25519PublicOf } from '@kuiralabs/midnight-account';
import { type DiscoveredCoin, coinStore, contractCoinCommitment, readAccountZswap, walkInbox } from './coins.ts';
import { type Connection, connect } from './connect.ts';
import { JubjubDevice, K256Device, type OwnerDevice, recoverUseCounter } from './device.ts';
import { GENESIS_SEED } from './localnet.ts';
import { OWNER_PATHS, stateFile } from './profile.ts';
import { ownerCalls } from './ownerCalls.ts';
import { PRIVATE_STATE_ID } from './providers.ts';

// A rotation's new secret joins `pendingEncryptionSecrets` before the
// rotation is submitted, and no secret is ever dropped: a rotation that lands
// while the script dies, or one still in the mempool when a retry signs
// another, never loses its key. The session makes whichever secret matches
// `enc_key` on chain the current one. Retired secrets are kept, so the
// owner's walk still opens entries sealed before a rotation.
//
// `deviceArm` is the boot device's arm, v1 when absent. Its `deviceSk` is a
// decimal JubJub scalar on v1 and 32 bytes of hex on k1.
export type OwnerRecord = {
  readonly contractAddress: string;
  readonly deviceArm?: Arm;
  readonly deviceSk: string;
  readonly bootSalt: string;
  readonly encryptionSecret: string;
  readonly pendingEncryptionSecrets?: readonly string[];
  readonly retiredEncryptionSecrets?: readonly string[];
  readonly pendingChanges?: readonly ChangeJson[];
};

// A change coin the owner's spend will create, recorded before the spend is
// submitted (INV-4): until an inbox entry describes it, only this record can
// find it again.
type ChangeJson = { readonly nonce: string; readonly color: string; readonly value: string };
const changeToJson = (coin: SealedCoin): ChangeJson => ({ nonce: hexOf(coin.nonce), color: hexOf(coin.color), value: coin.value.toString() });
const changeFromJson = (json: ChangeJson): SealedCoin => ({ nonce: fromHex(json.nonce, 32), color: fromHex(json.color, 32), value: BigInt(json.value) });

export const OWNER_RECORD = stateFile('owner.json');

export const readOwner = (): OwnerRecord => JSON.parse(readFileSync(OWNER_RECORD, 'utf8'));

const writeOwner = (record: OwnerRecord): void => writeFileSync(OWNER_RECORD, JSON.stringify(record, null, 2), { mode: 0o600 });

const publicHex = (secret: string): string => hexOf(x25519PublicOf(fromHex(secret, 32)));

// The record with the secret of `onChainKey` current: a pending one that
// landed is promoted, and the one it replaces retired. Undefined when no
// stored secret matches.
const matchChain = (record: OwnerRecord, onChainKey: string): OwnerRecord | undefined => {
  if (publicHex(record.encryptionSecret) === onChainKey) return record;
  const pending = record.pendingEncryptionSecrets ?? [];
  const landed = pending.find((secret) => publicHex(secret) === onChainKey);
  if (landed === undefined) return undefined;
  return {
    ...record,
    encryptionSecret: landed,
    pendingEncryptionSecrets: pending.filter((secret) => secret !== landed),
    retiredEncryptionSecrets: [record.encryptionSecret, ...(record.retiredEncryptionSecrets ?? [])],
  };
};

// Newest first: the current secret, then the retired ones, then any pending
// that never landed (no entry can be sealed to those, but none is dropped).
const ownerSecrets = (record: OwnerRecord): readonly Bytes32[] =>
  [record.encryptionSecret, ...(record.retiredEncryptionSecrets ?? []), ...(record.pendingEncryptionSecrets ?? [])].map((secret) => fromHex(secret, 32));

export type Session = Awaited<ReturnType<typeof openSessionOver<Connection>>>;

// The owner's session over a connection the caller made, to the account the
// owner record names: whoever pays the fees, the owner's keys and records are
// the same.
export const openSessionOver = async <C extends Connection>(connection: C) => {
  let owner = readOwner();
  if (connection.address !== owner.contractAddress) {
    throw new Error(`the connection is to ${connection.address}, but the owner record is for ${owner.contractAddress}`);
  }
  const { self, providers, readLedger } = connection;
  const device: OwnerDevice = owner.deviceArm === 'k1' ? new K256Device(fromHex(owner.deviceSk, 32)) : new JubjubDevice(BigInt(owner.deviceSk));
  const calls = ownerCalls(connection, device);

  const state = await readLedger();
  if (state.device_count > 0n) device.useCounter = recoverUseCounter(state, self, device.arm, device.pk);
  // Promotes a rotation that landed since the record was last written.
  const syncEncryptionSecret = async (): Promise<void> => {
    const matched = matchChain(owner, hexOf((await readLedger()).enc_key));
    if (matched === undefined) throw new Error('no stored encryption secret matches enc_key on chain');
    if (matched !== owner) {
      owner = matched;
      writeOwner(owner);
    }
  };
  await syncEncryptionSecret();

  // MIP-0012 section 6.5: the inbox walk, into the store the witness reads.
  const refreshCoins = async (): Promise<readonly DiscoveredCoin[]> => {
    const coins = walkInbox(await readLedger(), ownerSecrets(owner), self, await readAccountZswap(connection.address));
    await providers.privateStateProvider.set(PRIVATE_STATE_ID, coinStore(coins));
    return coins;
  };

  // Records the change a spend about to be submitted will create.
  const expectChange = (change: SealedCoin): void => {
    owner = { ...owner, pendingChanges: [...(owner.pendingChanges ?? []), changeToJson(change)] };
    writeOwner(owner);
  };

  // INV-4: every recorded change the chain created gets its inbox entry, and
  // is then forgotten; one the chain has not created is kept, in case its
  // spend is still in flight.
  const settleChanges = async (): Promise<number> => {
    const pending = (owner.pendingChanges ?? []).map(changeFromJson);
    if (pending.length === 0) return 0;
    const zswap = await readAccountZswap(connection.address);
    const described = new Set(walkInbox(await readLedger(), ownerSecrets(owner), self, zswap).map((coin) => contractCoinCommitment(coin, self)));
    let backfilled = 0;
    for (const change of pending) {
      const commitment = contractCoinCommitment(change, self);
      if (!zswap.outputs.has(commitment)) continue;
      if (!described.has(commitment)) {
        await calls.appendInbox(sealInboxEntry((await readLedger()).enc_key, change));
        backfilled += 1;
      }
      owner = { ...owner, pendingChanges: (owner.pendingChanges ?? []).filter((recorded) => recorded.nonce !== hexOf(change.nonce)) };
      writeOwner(owner);
    }
    return backfilled;
  };

  // MIP-0012 section 6.7: re-encrypts every held coin that no entry under
  // the current key describes, so the walk succeeds with that secret alone.
  const reencryptHoldings = async (): Promise<number> => {
    const stale = (await refreshCoins()).filter((coin) => !coin.isSpent && coin.keyIndex !== 0);
    const encKey = (await readLedger()).enc_key;
    for (const coin of stale) {
      await calls.appendInbox(sealInboxEntry(encKey, coin));
    }
    return stale.length;
  };

  // MIP-0012 section 6.7: `rotate_enc_key`, then the re-encryption.
  const rotateEncKey = async (): Promise<number> => {
    const next = x25519KeyPair();
    owner = { ...owner, pendingEncryptionSecrets: [...(owner.pendingEncryptionSecrets ?? []), hexOf(next.secret)] };
    writeOwner(owner);
    await calls.rotateEncKey(next.public);
    await syncEncryptionSecret();
    return reencryptHoldings();
  };

  // A change a crashed run left without its inbox entry.
  const recovered = await settleChanges();
  if (recovered > 0) console.log(`  backfilled ${recovered} change coin(s) an interrupted run left without an inbox entry`);

  return {
    ...connection,
    device,
    bootSalt: fromHex(owner.bootSalt, 32),
    encSecret: (): Bytes32 => fromHex(owner.encryptionSecret, 32),
    calls,
    expectChange,
    settleChanges,
    refreshCoins,
    reencryptHoldings,
    rotateEncKey,
  };
};

// The owner's session paid by the genesis wallet, which the scripts that move
// that wallet's own funds reach as `wallet`.
export const openSession = async () => openSessionOver(await connect(readOwner().contractAddress, GENESIS_SEED, OWNER_PATHS));
