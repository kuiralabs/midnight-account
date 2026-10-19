// The owner's session on an account: the connection whose wallet pays the
// owner's fees, and the owner's records, kept through the application's
// owner store. The device's use counter and the coin store are not kept
// anywhere: both are recovered from chain.

import { type Bytes32, type SealedCoin, fromHex, hexOf, sealInboxEntry, x25519KeyPair, x25519PublicOf } from '@kuiralabs/midnight-account';
import { type DiscoveredCoin, coinStore, contractCoinCommitment, readAccountZswap, walkInbox } from './coins.ts';
import type { Connection } from './connect.ts';
import { JubjubDevice, K256Device, type OwnerDevice, recoverUseCounter } from './device.ts';
import { ownerCalls } from './ownerCalls.ts';
import type { IssuedResponse } from './mailbox.ts';
import type { ChangeJson, OwnerRecord, OwnerStore } from './ownerStore.ts';
import { PRIVATE_STATE_ID } from './providers.ts';

const changeToJson = (coin: SealedCoin): ChangeJson => ({ nonce: hexOf(coin.nonce), color: hexOf(coin.color), value: coin.value.toString() });
const changeFromJson = (json: ChangeJson): SealedCoin => ({ nonce: fromHex(json.nonce, 32), color: fromHex(json.color, 32), value: BigInt(json.value) });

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

// The records `store` holds, which a session needs: a store a deploy has not
// written yet holds none.
export const ownerRecordOf = (store: OwnerStore): OwnerRecord => {
  const record = store.readOwner();
  if (record === undefined) throw new Error('the owner store holds no account: deploy one first');
  return record;
};

// The device the records hold the secret of.
export const ownerDeviceOf = (record: OwnerRecord): OwnerDevice =>
  record.deviceArm === 'k1' ? new K256Device(fromHex(record.deviceSk, 32)) : new JubjubDevice(BigInt(record.deviceSk));

// Where the owner's sealed responses go besides the mailbox: a courier that
// carries each to its agent off chain (a link, a QR code, a file), for an
// agent that cannot read the chain. Re-seals after a rotation go the same way.
export type ResponseCourier = (response: IssuedResponse) => void;

export type SessionOptions = { readonly courier?: ResponseCourier };

// The owner's session over a connection the caller made, to the account the
// store's records name: whoever pays the fees, the owner's keys and records
// are the same.
export const openSessionOver = async <C extends Connection>(connection: C, store: OwnerStore, { courier }: SessionOptions = {}) => {
  let owner = ownerRecordOf(store);
  const writeOwner = (record: OwnerRecord): void => store.writeOwner(record);
  if (connection.address !== owner.contractAddress) {
    throw new Error(`the connection is to ${connection.address}, but the owner record is for ${owner.contractAddress}`);
  }
  const { self, providers, readLedger } = connection;
  const device = ownerDeviceOf(owner);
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
    const coins = walkInbox(await readLedger(), ownerSecrets(owner), self, await readAccountZswap(connection.context.network, connection.address));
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
    const zswap = await readAccountZswap(connection.context.network, connection.address);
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
  if (recovered > 0) connection.context.progress({ kind: 'changes-backfilled', coins: recovered });

  return {
    ...connection,
    store,
    courier,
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
