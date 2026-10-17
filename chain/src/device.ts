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
  k1PublicKey,
  sha256,
  signK1Digest,
  signV1,
  v1PublicKey,
} from '@kuiralabs/midnight-account';
import type { Ledger } from '../managed/Account/contract/index.js';

export const toJubjubPoint = (point: Point): JubjubPoint => constructJubjubPoint(point.x, point.y);

export const toSecp256k1Point = (point: Point): Secp256k1Point => ({ x: point.x, y: point.y, identity: false });

// The authorising material a gated circuit takes, per arm.
export type V1Authorisation = readonly [pk: JubjubPoint, useCounter: bigint, sigR: JubjubPoint, sigS: bigint, grindNonce: bigint];
export type K1Authorisation = readonly [pk: Secp256k1Point, useCounter: bigint, sig: K1Signature];

// Schnorr over the ground challenge (MIP-0013 section 5.3).
export class JubjubDevice {
  readonly arm = 'v1';
  readonly sk: bigint;
  readonly pk: Point;
  // Not readable state: the holder tracks it (MIP-0013 section 6).
  useCounter = 0n;

  constructor(sk: bigint) {
    this.sk = sk;
    this.pk = v1PublicKey(sk);
  }

  authorise(self: Bytes32, call: DeviceCall, authNonce: bigint): V1Authorisation {
    const { sigR, s, grindNonce } = signV1(this.sk, (announcement, grind) =>
      deviceChallengePreimage(self, { arm: 'v1', pk: this.pk, sigR: announcement, grindNonce: grind }, call, authNonce),
    );
    return [toJubjubPoint(this.pk), this.useCounter, toJubjubPoint(sigR), s, grindNonce];
  }
}

// ECDSA with the challenge itself as the digest (the schemes draft 2.2).
export class K256Device {
  readonly arm = 'k1';
  readonly sk: Uint8Array;
  readonly pk: Point;
  useCounter = 0n;

  constructor(sk: Uint8Array) {
    this.sk = sk;
    this.pk = k1PublicKey(sk);
  }

  authorise(self: Bytes32, call: DeviceCall, authNonce: bigint): K1Authorisation {
    const h = sha256(deviceChallengePreimage(self, { arm: 'k1', pk: this.pk }, call, authNonce));
    return [toSecp256k1Point(this.pk), this.useCounter, signK1Digest(this.sk, h)];
  }
}

export type OwnerDevice = JubjubDevice | K256Device;

// MIP-0013 section 6: the holder's use counter, recovered from chain. The
// device's live entry is the one at its current counter; every gated call
// advances `auth_nonce`, so the counter is at most `auth_nonce`.
export const recoverUseCounter = (state: Ledger, self: Bytes32, arm: Arm, pk: Point): bigint => {
  for (let counter = 0n; counter <= state.auth_nonce; counter++) {
    if (state.devices.member(sha256(deviceEntryPreimage(self, arm, pk, state.device_epoch, counter)))) return counter;
  }
  throw new Error('the device holds no entry on this account');
};
