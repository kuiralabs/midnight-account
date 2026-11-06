// Owner device keys as their holder keeps them, signing device calls for the
// chain build (compact-runtime 0.21.0): a JubJub key on the v1 arm (MIP-0013
// section 4) or a secp256k1 key on the k1 arm, enrolled with the envelope it
// signs in (MIP-0030 section 2). The
// signatures and challenges are the runtime-free recipes of ../../account/src; only
// the point types are this runtime's.

import { type JubjubPoint, type Secp256k1Point, constructJubjubPoint } from '@midnight-ntwrk/compact-runtime';
import {
  type Arm,
  type Bytes32,
  type DeviceCall,
  type DeviceKey,
  type Envelope,
  type K1Signature,
  type Point,
  type ReadKeyAttestation,
  attestReadKey,
  deviceChallengePreimage,
  deviceEntryPreimage,
  envelopeDigest,
  fromHex,
  hexOf,
  k1PublicKey,
  k1SecretKey,
  sha256,
  signK1Digest,
  signV1,
  v1PublicKey,
  v1SecretKey,
} from '@kuiralabs/midnight-account';
import type { Ledger } from '../managed/Account/contract/index.js';

export const toJubjubPoint = (point: Point): JubjubPoint => constructJubjubPoint(point.x, point.y);

export const toSecp256k1Point = (point: Point): Secp256k1Point => ({ x: point.x, y: point.y, identity: false });

// The authorising material a gated circuit takes, per arm.
export type V1Authorisation = readonly [pk: JubjubPoint, useCounter: bigint, sigR: JubjubPoint, sigS: bigint, grindNonce: bigint];
export type K1Authorisation = readonly [pk: Secp256k1Point, envelope: bigint, useCounter: bigint, sig: K1Signature];

// An owner device as the SDK uses it: the arm and public key it signs on (and
// on k1 the envelope its entry binds),
// the use counter of its live entry (MIP-0013 section 6; recovered from
// chain, never stored), the authorisation it signs for a gated call, and its
// attestation of its read key in the owner-device mailbox. A device whose
// secret is held here is one implementation; a device that signs elsewhere
// (a phone, a passkey) is another.
export type OwnerDevice =
  | {
      readonly arm: 'v1';
      readonly pk: Point;
      useCounter: bigint;
      authorise(self: Bytes32, call: DeviceCall, authNonce: bigint): V1Authorisation;
      attestReadKey(readKey: Bytes32): ReadKeyAttestation;
    }
  | {
      readonly arm: 'k1';
      readonly pk: Point;
      readonly envelope: Envelope;
      useCounter: bigint;
      authorise(self: Bytes32, call: DeviceCall, authNonce: bigint): K1Authorisation;
      attestReadKey(readKey: Bytes32): ReadKeyAttestation;
    };

// The key an owner device is enrolled under.
export const deviceKeyOf = (device: OwnerDevice): DeviceKey =>
  device.arm === 'v1' ? { arm: 'v1', pk: device.pk } : { arm: 'k1', pk: device.pk, envelope: device.envelope };

// Schnorr over the ground challenge (MIP-0013 section 5.3), with the secret
// held in this process. The secret is not a property: printing the device
// does not print it, and only `secretText` gives it out, for the store that
// keeps it.
export class JubjubDevice {
  readonly arm = 'v1';
  readonly pk: Point;
  useCounter = 0n;
  readonly #sk: bigint;

  constructor(sk: bigint) {
    this.#sk = sk;
    this.pk = v1PublicKey(sk);
  }

  // The secret as a store keeps it: a decimal JubJub scalar.
  secretText(): string {
    return this.#sk.toString();
  }

  authorise(self: Bytes32, call: DeviceCall, authNonce: bigint): V1Authorisation {
    const { sigR, s, grindNonce } = signV1(this.#sk, (announcement, grind) =>
      deviceChallengePreimage(self, { arm: 'v1', pk: this.pk, sigR: announcement, grindNonce: grind }, call, authNonce),
    );
    return [toJubjubPoint(this.pk), this.useCounter, toJubjubPoint(sigR), s, grindNonce];
  }

  attestReadKey(readKey: Bytes32): ReadKeyAttestation {
    return attestReadKey(this.#sk, { arm: 'v1', pk: this.pk }, readKey);
  }
}

// ECDSA over the envelope's digest of the challenge (MIP-0030 section 2), with
// the secret held in this process. A key held here has no wallet prefix to
// sign under, so it signs in envelope 0, H(challenge); a wallet's signData
// key is another OwnerDevice, in envelope 1.
export class K256Device {
  readonly arm = 'k1';
  readonly envelope = 0;
  readonly pk: Point;
  useCounter = 0n;
  readonly #sk: Uint8Array;

  constructor(sk: Uint8Array) {
    this.#sk = sk;
    this.pk = k1PublicKey(sk);
  }

  // The secret as a store keeps it: 32 bytes of hex.
  secretText(): string {
    return hexOf(this.#sk);
  }

  authorise(self: Bytes32, call: DeviceCall, authNonce: bigint): K1Authorisation {
    const h = sha256(deviceChallengePreimage(self, { arm: 'k1', pk: this.pk }, call, authNonce));
    return [toSecp256k1Point(this.pk), BigInt(this.envelope), this.useCounter, signK1Digest(this.#sk, envelopeDigest(this.envelope, h))];
  }

  attestReadKey(readKey: Bytes32): ReadKeyAttestation {
    return attestReadKey(this.#sk, { arm: 'k1', pk: this.pk, envelope: this.envelope }, readKey);
  }
}

// A device whose secret this process holds.
export type LocalOwnerDevice = JubjubDevice | K256Device;

export const freshOwnerDevice = (arm: Arm): LocalOwnerDevice => (arm === 'v1' ? new JubjubDevice(v1SecretKey()) : new K256Device(k1SecretKey()));

// The device of a secret an application already holds, in `secretText`'s form.
export const ownerDeviceFromSecret = (arm: Arm, secret: string): LocalOwnerDevice =>
  arm === 'v1' ? new JubjubDevice(BigInt(secret)) : new K256Device(fromHex(secret, 32));

// The entry a device holds on the account now: the one at its current use
// counter, which removing it names. Throws when it holds none.
export const liveDeviceEntry = (state: Ledger, self: Bytes32, key: DeviceKey): Bytes32 =>
  sha256(deviceEntryPreimage(self, key, state.device_epoch, recoverUseCounter(state, self, key)));

// A device the account does not hold: never added, or removed by another device.
export class DeviceNotOnAccountError extends Error {
  override readonly name = 'DeviceNotOnAccountError';
}

// MIP-0013 section 6: the holder's use counter, recovered from chain. The
// device's live entry is the one at its current counter; every gated call
// advances `auth_nonce`, so the counter is at most `auth_nonce`.
export const isLiveDevice = (state: Ledger, self: Bytes32, key: DeviceKey): boolean => {
  try {
    recoverUseCounter(state, self, key);
    return true;
  } catch (error) {
    if (error instanceof DeviceNotOnAccountError) return false;
    throw error;
  }
};

export const recoverUseCounter = (state: Ledger, self: Bytes32, key: DeviceKey): bigint => {
  for (let counter = 0n; counter <= state.auth_nonce; counter++) {
    if (state.devices.member(sha256(deviceEntryPreimage(self, key, state.device_epoch, counter)))) return counter;
  }
  throw new DeviceNotOnAccountError('the device holds no entry on this account: it was never added, or another device removed it');
};
