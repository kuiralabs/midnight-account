// Grantee keys as an agent holds them, signing grant calls for the chain build
// (compact-runtime 0.20.0): a JubJub key on the v1 arm, or a secp256k1 key on
// the k1 arm under envelope 0 (grants draft section 3). Envelope-1 grantees
// are read-only (section 3.2), so an agent that spends signs under envelope 0.
// The signatures and challenges are the runtime-free recipes of ../../account/src;
// only the point types are this runtime's.

import {
  type Arm,
  type Bytes32,
  type GrantCall,
  type GrantOpenings,
  type GrantRecord,
  type K1Signature,
  type PaymentGrant,
  type PaymentSignature,
  type Point,
  authorisePayment,
  fromHex,
  grantChallengePreimage,
  hexOf,
  k1PublicKey,
  k1SecretKey,
  sha256,
  signK1Grant,
  signV1,
  v1PublicKey,
  v1SecretKey,
} from '@kuiralabs/midnight-account';
import { toJubjubPoint, toSecp256k1Point } from './device.ts';
import type { JubjubPoint, Secp256k1Point } from '@midnight-ntwrk/compact-runtime';

// The grant authorisation in section 6.1's order, per arm.
export type V1GrantAuthorisation = readonly [pk: JubjubPoint, ...GrantOpenings, sigR: JubjubPoint, sigS: bigint, grindNonce: bigint];
export type K1GrantAuthorisation = readonly [pk: Secp256k1Point, envelope: bigint, ...GrantOpenings, sig: K1Signature];

const SPENDING_ENVELOPE = 0;

// The secret is not a property: printing a grantee does not print it, and
// only `secretText` gives it out, for the store that keeps it.
export class JubjubGrantee {
  readonly arm = 'v1';
  readonly key: { readonly arm: 'v1'; readonly pk: Point };
  readonly #sk: bigint;

  constructor(sk: bigint) {
    this.#sk = sk;
    this.key = { arm: 'v1', pk: v1PublicKey(sk) };
  }

  // The secret as a store keeps it: a decimal JubJub scalar.
  secretText(): string {
    return this.#sk.toString();
  }

  authorise(self: Bytes32, record: GrantRecord, call: GrantCall, openings: GrantOpenings): V1GrantAuthorisation {
    const { sigR, s, grindNonce } = signV1(this.#sk, (announcement, grind) =>
      grantChallengePreimage(self, { arm: 'v1', pk: this.key.pk, sigR: announcement, grindNonce: grind }, record, call),
    );
    return [toJubjubPoint(this.key.pk), ...openings, toJubjubPoint(sigR), s, grindNonce];
  }

  // The x402 authorisation of a payment made under this key's grant.
  authorisePayment(grant: Omit<PaymentGrant, 'key'>, commitment: Bytes32, resource: string): PaymentSignature {
    return authorisePayment(this.#sk, { ...grant, key: this.key }, commitment, resource);
  }
}

export class K256Grantee {
  readonly arm = 'k1';
  readonly key: { readonly arm: 'k1'; readonly pk: Point; readonly envelope: typeof SPENDING_ENVELOPE };
  readonly #sk: Uint8Array;

  constructor(sk: Uint8Array) {
    this.#sk = sk;
    this.key = { arm: 'k1', pk: k1PublicKey(sk), envelope: SPENDING_ENVELOPE };
  }

  // The secret as a store keeps it: 32 bytes of hex.
  secretText(): string {
    return hexOf(this.#sk);
  }

  authorise(self: Bytes32, record: GrantRecord, call: GrantCall, openings: GrantOpenings): K1GrantAuthorisation {
    const h = sha256(grantChallengePreimage(self, { arm: 'k1', pk: this.key.pk }, record, call));
    return [toSecp256k1Point(this.key.pk), BigInt(this.key.envelope), ...openings, signK1Grant(this.#sk, this.key.envelope, h)];
  }

  // The x402 authorisation of a payment made under this key's grant.
  authorisePayment(grant: Omit<PaymentGrant, 'key'>, commitment: Bytes32, resource: string): PaymentSignature {
    return authorisePayment(this.#sk, { ...grant, key: this.key }, commitment, resource);
  }
}

export type Grantee = JubjubGrantee | K256Grantee;

export const freshGrantee = (arm: Arm): Grantee => (arm === 'v1' ? new JubjubGrantee(v1SecretKey()) : new K256Grantee(k1SecretKey()));

// The grantee of a secret an application already holds, in `secretText`'s form.
export const granteeFromSecret = (arm: Arm, secret: string): Grantee =>
  arm === 'v1' ? new JubjubGrantee(BigInt(secret)) : new K256Grantee(fromHex(secret, 32));

