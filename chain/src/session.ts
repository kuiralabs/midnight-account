// The owner's session on the account recorded in chain/.state/owner.json:
// the genesis wallet that pays the owner's fees, the owner's own
// private-state store, and the owner's key material. The device's use counter
// and the coin store are not kept anywhere: both are recovered from chain.

import { readFileSync, writeFileSync } from 'node:fs';
import { type Bytes32, type DeviceCall, fromHex, hexOf, sealInboxEntry, x25519KeyPair, x25519PublicOf } from '../../src/index.ts';
import { type DiscoveredCoin, coinStore, readAccountZswap, walkInbox } from './coins.ts';
import { connect } from './connect.ts';
import { JubjubDevice, type V1Authorisation, recoverUseCounter } from './device.ts';
import { GENESIS_SEED } from './localnet.ts';
import { OWNER_STORE, PRIVATE_STATE_ID } from './providers.ts';

// A rotation's new secret joins `pendingEncryptionSecrets` before the
// rotation is submitted, and no secret is ever dropped: a rotation that lands
// while the script dies, or one still in the mempool when a retry signs
// another, never loses its key. The session makes whichever secret matches
// `enc_key` on chain the current one. Retired secrets are kept, so the
// owner's walk still opens entries sealed before a rotation.
type OwnerRecord = {
  readonly contractAddress: string;
  readonly deviceSk: string;
  readonly bootSalt: string;
  readonly encryptionSecret: string;
  readonly pendingEncryptionSecrets?: readonly string[];
  readonly retiredEncryptionSecrets?: readonly string[];
};

export const OWNER_RECORD = new URL('../.state/owner.json', import.meta.url);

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

export type Session = Awaited<ReturnType<typeof openSession>>;

export const openSession = async () => {
  let owner = readOwner();
  const connection = await connect(owner.contractAddress, GENESIS_SEED, OWNER_STORE);
  const { account, self, providers, readLedger } = connection;
  const device = new JubjubDevice(BigInt(owner.deviceSk));

  const state = await readLedger();
  if (state.device_count > 0n) device.useCounter = recoverUseCounter(state, self, device.pk);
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

  // One device-gated call, signed over the current `auth_nonce`; the holder's
  // counter advances once it lands.
  const asDevice = async <T>(call: DeviceCall, run: (auth: V1Authorisation) => Promise<T>): Promise<T> => {
    const result = await run(device.authorise(self, call, (await readLedger()).auth_nonce));
    device.useCounter += 1n;
    return result;
  };

  // MIP-0012 section 6.5: the inbox walk, into the store the witness reads.
  const refreshCoins = async (): Promise<readonly DiscoveredCoin[]> => {
    const coins = walkInbox(await readLedger(), ownerSecrets(owner), self, await readAccountZswap(connection.address));
    await providers.privateStateProvider.set(PRIVATE_STATE_ID, coinStore(coins));
    return coins;
  };

  // MIP-0012 section 6.7: re-encrypts every held coin that no entry under
  // the current key describes, so the walk succeeds with that secret alone.
  const reencryptHoldings = async (): Promise<number> => {
    const stale = (await refreshCoins()).filter((coin) => !coin.isSpent && coin.keyIndex !== 0);
    const encKey = (await readLedger()).enc_key;
    for (const coin of stale) {
      const entry = sealInboxEntry(encKey, coin);
      await asDevice({ circuit: 'append_inbox', entry }, (auth) => account.callTx.append_inbox_with_jubjub(entry, ...auth));
    }
    return stale.length;
  };

  // MIP-0012 section 6.7: `rotate_enc_key`, then the re-encryption.
  const rotateEncKey = async (): Promise<number> => {
    const next = x25519KeyPair();
    owner = { ...owner, pendingEncryptionSecrets: [...(owner.pendingEncryptionSecrets ?? []), hexOf(next.secret)] };
    writeOwner(owner);
    await asDevice({ circuit: 'rotate_enc_key', newKey: next.public }, (auth) => account.callTx.rotate_enc_key_with_jubjub(next.public, ...auth));
    await syncEncryptionSecret();
    return reencryptHoldings();
  };

  return {
    ...connection,
    device,
    bootSalt: fromHex(owner.bootSalt, 32),
    encSecret: (): Bytes32 => fromHex(owner.encryptionSecret, 32),
    asDevice,
    refreshCoins,
    reencryptHoldings,
    rotateEncKey,
  };
};
