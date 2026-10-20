// Device keys as their holders keep them: the key and its use counter, which
// is not readable state (MIP-0013 section 6). Each signs a device call in its
// own arm's form and returns the authorising material the circuit takes.

import type { JubjubPoint, Secp256k1Point } from '@midnight-ntwrk/compact-runtime';
import {
  type Bytes32,
  type DeviceCall,
  type Envelope,
  type K1Signature,
  type Point,
  deviceChallengePreimage,
  envelopeDigest,
  k1PublicKey,
  k1SecretKey,
  sha256,
  signK1Digest,
  signV1,
  v1PublicKey,
  v1SecretKey,
} from '../../src/index.ts';
import { toRuntimePoint, toRuntimeSecp256k1 } from './runtime.ts';

// MIP-0013 section 4 for v1; the schemes draft 4.2 for k1.
export type V1Authorisation = readonly [pk: JubjubPoint, useCounter: bigint, sigR: JubjubPoint, sigS: bigint, grindNonce: bigint];
export type K1Authorisation = readonly [pk: Secp256k1Point, envelope: bigint, useCounter: bigint, sig: K1Signature];

// Schnorr over the ground challenge (MIP-0013 section 5.3).
export class JubjubDevice {
  readonly arm = 'v1';
  readonly sk: bigint;
  readonly pk: Point;
  useCounter = 0n;

  constructor(sk: bigint = v1SecretKey()) {
    this.sk = sk;
    this.pk = v1PublicKey(sk);
  }

  authorise(self: Bytes32, call: DeviceCall, authNonce: bigint): V1Authorisation {
    const { sigR, s, grindNonce } = signV1(this.sk, (announcement, grind) =>
      deviceChallengePreimage(self, { arm: 'v1', pk: this.pk, sigR: announcement, grindNonce: grind }, call, authNonce),
    );
    return [toRuntimePoint(this.pk), this.useCounter, toRuntimePoint(sigR), s, grindNonce];
  }
}

// ECDSA over the envelope's digest of the challenge, in the one envelope the
// key is enrolled with (MIP-0030 section 2).
export class K256Device {
  readonly arm = 'k1';
  readonly sk: Uint8Array;
  readonly pk: Point;
  readonly envelope: Envelope;
  useCounter = 0n;

  constructor(sk: Uint8Array = k1SecretKey(), envelope: Envelope = 0) {
    this.sk = sk;
    this.pk = k1PublicKey(sk);
    this.envelope = envelope;
  }

  authorise(self: Bytes32, call: DeviceCall, authNonce: bigint): K1Authorisation {
    const h = sha256(deviceChallengePreimage(self, { arm: 'k1', pk: this.pk }, call, authNonce));
    return [toRuntimeSecp256k1(this.pk), BigInt(this.envelope), this.useCounter, signK1Digest(this.sk, envelopeDigest(this.envelope, h))];
  }
}

export type Device = JubjubDevice | K256Device;
