// The owner's session on an account: the connection whose wallet pays the
// owner's fees, and the owner's records, kept through the application's
// owner store. The device's use counter and the coin store are not kept
// anywhere: both are recovered from chain.

import {
  type Bytes32,
  type DeviceKey,
  type ReadKeyAttestation,
  type SealedCoin,
  currentSecretFrom,
  deviceReadKeysFrom,
  fromHex,
  hexOf,
  readKeyAttestationBytes,
  readKeyAttestationFrom,
  sealInboxEntry,
  sealOwnerSecret,
  x25519KeyPair,
  x25519PublicOf,
} from '@kuiralabs/midnight-account';
import { type DiscoveredCoin, coinStore, contractCoinCommitment, readAccountZswap, walkInbox } from './coins.ts';
import type { Connection } from './connect.ts';
import { type OwnerDevice, deviceKeyOf, isLiveDevice, recoverUseCounter } from './device.ts';
import { ownerCalls } from './ownerCalls.ts';
import { type IssuedResponse, appendEntries, inboxEntries } from './mailbox.ts';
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

export const attestationHex = (attestation: ReadKeyAttestation): string => hexOf(readKeyAttestationBytes(attestation));

// An attestation a record keeps; one that no longer reads is a fault in the store.
export const attestationOf = (hex: string): ReadKeyAttestation => {
  const attestation = readKeyAttestationFrom(fromHex(hex, hex.length / 2));
  if (attestation === undefined) throw new Error('the owner store holds a device attestation that does not read');
  return attestation;
};

const sameKey = (a: DeviceKey, b: DeviceKey): boolean => a.arm === b.arm && a.pk.x === b.pk.x && a.pk.y === b.pk.y;

// Newest first: the current secret, then the retired ones, then any pending
// that never landed (no entry can be sealed to those, but none is dropped).
export const ownerSecretsOf = (record: OwnerRecord): readonly Bytes32[] =>
  [record.encryptionSecret, ...(record.retiredEncryptionSecrets ?? []), ...(record.pendingEncryptionSecrets ?? [])].map((secret) => fromHex(secret, 32));

export type Session = Awaited<ReturnType<typeof openSessionOver<Connection>>>;

// The records `store` holds, which a session needs: a store a deploy has not
// written yet holds none.
export const ownerRecordOf = (store: OwnerStore): OwnerRecord => {
  const record = store.readOwner();
  if (record === undefined) throw new Error('the owner store holds no account: deploy one first');
  return record;
};

// Where the owner's sealed responses go besides the mailbox: a courier that
// carries each to its agent off chain (a link, a QR code, a file), for an
// agent that cannot read the chain. Re-seals after a rotation go the same way.
export type ResponseCourier = (response: IssuedResponse) => void;

// `deviceReadSecret` is this device's read key in the owner-device mailbox
// (an X25519 secret the application keeps beside the device key): with it,
// the session catches up on a rotation another device made, and lists the
// device so later rotations reach it.
export type SessionOptions = { readonly courier?: ResponseCourier; readonly deviceReadSecret?: Bytes32 };

// The owner's session over a connection the caller made, to the account the
// store's records name, signed by the owner's `device`: whoever pays the
// fees, the owner's keys and records are the same.
export const openSessionOver = async <C extends Connection>(connection: C, store: OwnerStore, device: OwnerDevice, { courier, deviceReadSecret }: SessionOptions = {}) => {
  let owner = ownerRecordOf(store);
  const writeOwner = (record: OwnerRecord): void => store.writeOwner(record);
  if (connection.address !== owner.contractAddress) {
    throw new Error(`the connection is to ${connection.address}, but the owner record is for ${owner.contractAddress}`);
  }
  const { self, providers, readLedger } = connection;
  const calls = ownerCalls(connection, device);

  const state = await readLedger();
  if (state.device_count > 0n) device.useCounter = recoverUseCounter(state, self, device);
  const ownReadKey = deviceReadSecret === undefined ? undefined : hexOf(x25519PublicOf(deviceReadSecret));
  // Promotes a rotation that landed since the record was last written: this
  // device's own, or, sealed to this device in the owner-device mailbox,
  // another device's.
  const syncEncryptionSecret = async (): Promise<void> => {
    const current = await readLedger();
    const matched = matchChain(owner, hexOf(current.enc_key));
    if (matched !== undefined) {
      if (matched !== owner) {
        owner = matched;
        writeOwner(owner);
      }
      return;
    }
    const sealed = deviceReadSecret === undefined ? undefined : currentSecretFrom(deviceReadSecret, self, inboxEntries(current), current.enc_key);
    if (sealed === undefined) throw new Error('no stored encryption secret matches enc_key on chain, and none was sealed to this device');
    owner = { ...owner, encryptionSecret: hexOf(sealed), retiredEncryptionSecrets: [owner.encryptionSecret, ...(owner.retiredEncryptionSecrets ?? [])] };
    writeOwner(owner);
  };
  await syncEncryptionSecret();

  // Lists `readKey` (hex) among the account's owner devices, or drops it.
  const listDeviceReadKey = (readKey: string): void => {
    if ((owner.deviceReadKeys ?? []).includes(readKey)) return;
    owner = { ...owner, deviceReadKeys: [...(owner.deviceReadKeys ?? []), readKey] };
    writeOwner(owner);
  };
  const dropDeviceReadKey = (readKey: string): void => {
    owner = { ...owner, deviceReadKeys: (owner.deviceReadKeys ?? []).filter((listed) => listed !== readKey) };
    writeOwner(owner);
  };
  if (ownReadKey !== undefined) listDeviceReadKey(ownReadKey);

  const ownKey = deviceKeyOf(device);
  // This device's read key as it signs it, for the devices it tells of itself.
  const ownAttestation = (): ReadKeyAttestation => {
    if (deviceReadSecret === undefined) throw new Error('this session has no read key of its own: open it with deviceReadSecret');
    return device.attestReadKey(x25519PublicOf(deviceReadSecret));
  };

  // Another device's attested read key, kept (the newest per device).
  const listDeviceAttestation = (attestation: ReadKeyAttestation): void => {
    if (sameKey(attestation.key, ownKey)) return;
    const others = (owner.deviceAttestations ?? []).filter((listed) => !sameKey(attestationOf(listed).key, attestation.key));
    owner = { ...owner, deviceAttestations: [...others, attestationHex(attestation)] };
    writeOwner(owner);
  };
  // The read keys other devices told this one of, signed by a device live on the account.
  const learnDeviceReadKeys = async (): Promise<void> => {
    if (deviceReadSecret === undefined) return;
    const current = await readLedger();
    for (const attestation of deviceReadKeysFrom(deviceReadSecret, self, inboxEntries(current), (key) => isLiveDevice(current, self, key))) {
      const listed = (owner.deviceAttestations ?? []).includes(attestationHex(attestation));
      if (!listed) listDeviceAttestation(attestation);
    }
  };
  await learnDeviceReadKeys();

  // The attested read keys of the other devices live on the account now.
  const liveAttestations = async (): Promise<ReadKeyAttestation[]> => {
    const current = await readLedger();
    return (owner.deviceAttestations ?? []).map(attestationOf).filter((attestation) => isLiveDevice(current, self, attestation.key));
  };

  // The read keys of the account's other owner devices: those listed, and
  // those attested by a device still live.
  const otherDeviceReadKeys = async (): Promise<Bytes32[]> => {
    const listed = (owner.deviceReadKeys ?? []).filter((readKey) => readKey !== ownReadKey);
    const attested = (await liveAttestations()).map((attestation) => hexOf(attestation.readKey));
    return [...new Set([...listed, ...attested])].map((readKey) => fromHex(readKey, 32));
  };

  // The devices being added, owed the account once their add lands.
  const devicesJoining = (): ReadKeyAttestation[] => (owner.devicesJoining ?? []).map(attestationOf);
  const oweJoining = (attestation: ReadKeyAttestation): void => {
    const hex = attestationHex(attestation);
    if ((owner.devicesJoining ?? []).includes(hex)) return;
    owner = { ...owner, devicesJoining: [...(owner.devicesJoining ?? []), hex] };
    writeOwner(owner);
  };
  const clearJoining = (attestation: ReadKeyAttestation): void => {
    const hex = attestationHex(attestation);
    owner = { ...owner, devicesJoining: (owner.devicesJoining ?? []).filter((listed) => listed !== hex) };
    writeOwner(owner);
  };

  // The current secret sealed to every other owner device, then the debt cleared.
  const resealToDevices = async (): Promise<void> => {
    const encSecret = fromHex(owner.encryptionSecret, 32);
    await appendEntries(calls, (await otherDeviceReadKeys()).flatMap((readKey) => sealOwnerSecret(readKey, self, encSecret)));
    owner = { ...owner, deviceResealPending: false };
    writeOwner(owner);
  };
  // A rotation an interrupted run made, whose re-seal to the other devices it never finished.
  if (owner.deviceResealPending === true) await resealToDevices();

  // MIP-0012 section 6.5: the inbox walk, into the store the witness reads.
  const refreshCoins = async (): Promise<readonly DiscoveredCoin[]> => {
    const coins = walkInbox(await readLedger(), ownerSecretsOf(owner), self, await readAccountZswap(connection.context.network, connection.address));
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
    const described = new Set(walkInbox(await readLedger(), ownerSecretsOf(owner), self, zswap).map((coin) => contractCoinCommitment(coin, self)));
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
    await appendEntries(calls, stale.map((coin) => sealInboxEntry(encKey, coin)));
    return stale.length;
  };

  // MIP-0012 section 6.7's `rotate_enc_key` alone. The re-seal to the other
  // devices is owed before the rotation is submitted, so an interruption never
  // leaves a device without it; the re-encryption is found again from chain.
  const rotateOnly = async (): Promise<void> => {
    const next = x25519KeyPair();
    owner = { ...owner, pendingEncryptionSecrets: [...(owner.pendingEncryptionSecrets ?? []), hexOf(next.secret)], deviceResealPending: true };
    writeOwner(owner);
    await calls.rotateEncKey(next.public);
    await syncEncryptionSecret();
  };

  // What a rotation owes the inbox: every held coin no entry under the
  // current key describes, re-encrypted, and the new secret sealed to every
  // other owner device; `settle` clears the devices' debt once the entries
  // have landed. The caller appends them, with others, in as few
  // transactions as the batch allows.
  const owedAfterRotation = async (): Promise<{ readonly entries: readonly Uint8Array[]; readonly reencrypted: number; readonly settle: () => void }> => {
    const stale = (await refreshCoins()).filter((coin) => !coin.isSpent && coin.keyIndex !== 0);
    const encKey = (await readLedger()).enc_key;
    const encSecret = fromHex(owner.encryptionSecret, 32);
    const entries = [...stale.map((coin) => sealInboxEntry(encKey, coin)), ...(await otherDeviceReadKeys()).flatMap((readKey) => sealOwnerSecret(readKey, self, encSecret))];
    const settle = (): void => {
      owner = { ...owner, deviceResealPending: false };
      writeOwner(owner);
    };
    return { entries, reencrypted: stale.length, settle };
  };

  // The rotation and all it owes: the re-encryption, then the new secret
  // sealed to every other owner device.
  const rotateEncKey = async (): Promise<number> => {
    await rotateOnly();
    const owed = await owedAfterRotation();
    await appendEntries(calls, owed.entries);
    owed.settle();
    return owed.reencrypted;
  };

  // A change a crashed run left without its inbox entry.
  const recovered = await settleChanges();
  if (recovered > 0) connection.context.progress({ kind: 'changes-backfilled', coins: recovered });

  return {
    ...connection,
    store,
    courier,
    device,
    bootSalt: owner.bootSalt === undefined ? undefined : fromHex(owner.bootSalt, 32),
    encSecret: (): Bytes32 => fromHex(owner.encryptionSecret, 32),
    calls,
    expectChange,
    settleChanges,
    refreshCoins,
    reencryptHoldings,
    rotateEncKey,
    rotateOnly,
    owedAfterRotation,
    listDeviceReadKey,
    dropDeviceReadKey,
    otherDeviceReadKeys,
    deviceReadSecret,
    ownAttestation,
    listDeviceAttestation,
    liveAttestations,
    devicesJoining,
    oweJoining,
    clearJoining,
  };
};
