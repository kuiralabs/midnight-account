// Owner device keys as their holder keeps them, signing device calls for the
// chain build (compact-runtime 0.20.0): a JubJub key on the v1 arm (MIP-0013
// section 4) or a secp256k1 key on the k1 arm (the schemes draft 4.2). The
// signatures and challenges are the runtime-free recipes of ../../account/src; only
// the point types are this runtime's.

import { type JubjubPoint, type Secp256k1Point, constructJubjubPoint } from '@midnight-ntwrk/compact-runtime';
import {
  type Arm,
  type Bytes32,
  type DeviceCall,
  type K1Signature,
  type Point,
  deviceChallengePreimage,
  deviceEntryPreimage,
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
export type K1Authorisation = readonly [pk: Secp256k1Point, useCounter: bigint, sig: K1Signature];

// An owner device as the SDK uses it: the arm and public key it signs on,
// the use counter of its live entry (MIP-0013 section 6; recovered from
// chain, never stored), and the authorisation it signs for a gated call. A
// device whose secret is held here is one implementation; a device that
// signs elsewhere (a phone, a passkey) is another.
export type OwnerDevice =
  | { readonly arm: 'v1'; readonly pk: Point; useCounter: bigint; authorise(self: Bytes32, call: DeviceCall, authNonce: bigint): V1Authorisation }
  | { readonly arm: 'k1'; readonly pk: Point; useCounter: bigint; authorise(self: Bytes32, call: DeviceCall, authNonce: bigint): K1Authorisation };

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
}

// ECDSA with the challenge itself as the digest (the schemes draft 2.2), with
// the secret held in this process.
export class K256Device {
  readonly arm = 'k1';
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
    return [toSecp256k1Point(this.pk), this.useCounter, signK1Digest(this.#sk, h)];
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
export const liveDeviceEntry = (state: Ledger, self: Bytes32, arm: Arm, pk: Point): Bytes32 =>
  sha256(deviceEntryPreimage(self, arm, pk, state.device_epoch, recoverUseCounter(state, self, arm, pk)));

// A device the account does not hold: never added, or removed by another device.
export class DeviceNotOnAccountError extends Error {
  override readonly name = 'DeviceNotOnAccountError';
}

// MIP-0013 section 6: the holder's use counter, recovered from chain. The
// device's live entry is the one at its current counter; every gated call
// advances `auth_nonce`, so the counter is at most `auth_nonce`.
export const recoverUseCounter = (state: Ledger, self: Bytes32, arm: Arm, pk: Point): bigint => {
  for (let counter = 0n; counter <= state.auth_nonce; counter++) {
    if (state.devices.member(sha256(deviceEntryPreimage(self, arm, pk, state.device_epoch, counter)))) return counter;
  }
  throw new DeviceNotOnAccountError('the device holds no entry on this account: it was never added, or another device removed it');
};
