// A JubJub device key as its holder keeps it, signing device calls for the
// chain build (compact-runtime 0.20.0). The signature and the challenge are
// the runtime-free recipes of ../../src; only the point type is this
// runtime's.

import { type JubjubPoint, constructJubjubPoint } from '@midnight-ntwrk/compact-runtime';
import { type Bytes32, type DeviceCall, type Point, deviceChallengePreimage, deviceEntryPreimage, sha256, signV1, v1PublicKey } from '../../src/index.ts';
import type { Ledger } from '../managed/Account/contract/index.js';

export const toJubjubPoint = (point: Point): JubjubPoint => constructJubjubPoint(point.x, point.y);

// MIP-0013 section 4: the authorising material a JubJub-gated circuit takes.
export type V1Authorisation = readonly [pk: JubjubPoint, useCounter: bigint, sigR: JubjubPoint, sigS: bigint, grindNonce: bigint];

export class JubjubDevice {
  readonly sk: bigint;
  readonly pk: Point;
  // Not readable state: the holder tracks it (MIP-0013 section 6).
  useCounter: bigint;

  constructor(sk: bigint, useCounter = 0n) {
    this.sk = sk;
    this.pk = v1PublicKey(sk);
    this.useCounter = useCounter;
  }

  authorise(self: Bytes32, call: DeviceCall, authNonce: bigint): V1Authorisation {
    const { sigR, s, grindNonce } = signV1(this.sk, (announcement, grind) =>
      deviceChallengePreimage(self, { arm: 'v1', pk: this.pk, sigR: announcement, grindNonce: grind }, call, authNonce),
    );
    return [toJubjubPoint(this.pk), this.useCounter, toJubjubPoint(sigR), s, grindNonce];
  }
}

// MIP-0013 section 6: the holder's use counter, recovered from chain. The
// device's live entry is the one at its current counter; every gated call
// advances `auth_nonce`, so the counter is at most `auth_nonce`.
export const recoverUseCounter = (state: Ledger, self: Bytes32, pk: Point): bigint => {
  for (let counter = 0n; counter <= state.auth_nonce; counter++) {
    if (state.devices.member(sha256(deviceEntryPreimage(self, 'v1', pk, state.device_epoch, counter)))) return counter;
  }
  throw new Error('the device holds no entry on this account');
};
