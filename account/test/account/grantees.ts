// Grantees as an agent or a dApp holds them (grants draft sections 3, 6.4
// and 6.5): a grantee key, the origin and slot its grant was issued under,
// the scope and salt the owner returned, and the running spend it must
// persist. Each signs a grant call in its arm's form and returns the grant
// authorisation in section 6.1's order.

import type { JubjubPoint, Secp256k1Point } from '@midnight-ntwrk/compact-runtime';
import {
  type Bytes32,
  type Envelope,
  type GrantCall,
  type GrantKey,
  type GrantOpenings,
  type GrantRecord,
  type Issued,
  type K1Signature,
  type Point,
  grantChallengePreimage,
  grantIdFor,
  grantOpenings,
  k1PublicKey,
  k1SecretKey,
  sha256,
  signK1Grant,
  signV1,
  v1PublicKey,
  v1SecretKey,
} from '../../src/index.ts';
import { toRuntimePoint, toRuntimeSecp256k1 } from './runtime.ts';

export type V1GrantAuthorisation = readonly [pk: JubjubPoint, ...GrantOpenings, sigR: JubjubPoint, sigS: bigint, grindNonce: bigint];
export type K1GrantAuthorisation = readonly [pk: Secp256k1Point, envelope: bigint, ...GrantOpenings, sig: K1Signature];

abstract class Grantee {
  abstract readonly key: GrantKey;
  issued: Issued | undefined;
  // The cumulative value released, which only the grantee tracks in the
  // clear (the record commits to it).
  spent = 0n;

  grantId(self: Bytes32): Bytes32 {
    return grantIdFor(self, this.key, this.holding().clientId, this.holding().slot);
  }

  holding(): Issued {
    if (this.issued === undefined) throw new Error('this grantee holds no grant');
    return this.issued;
  }

  protected openings(): GrantOpenings {
    return grantOpenings(this.holding(), this.spent);
  }
}

export class JubjubGrantee extends Grantee {
  readonly sk: bigint;
  readonly key: { readonly arm: 'v1'; readonly pk: Point };

  constructor(sk: bigint = v1SecretKey()) {
    super();
    this.sk = sk;
    this.key = { arm: 'v1', pk: v1PublicKey(sk) };
  }

  authorise(self: Bytes32, record: GrantRecord, call: GrantCall): V1GrantAuthorisation {
    const { sigR, s, grindNonce } = signV1(this.sk, (announcement, grind) =>
      grantChallengePreimage(self, { arm: 'v1', pk: this.key.pk, sigR: announcement, grindNonce: grind }, record, call),
    );
    return [toRuntimePoint(this.key.pk), ...this.openings(), toRuntimePoint(sigR), s, grindNonce];
  }
}

export class K256Grantee extends Grantee {
  readonly sk: Uint8Array;
  readonly key: { readonly arm: 'k1'; readonly pk: Point; readonly envelope: Envelope };

  constructor(envelope: Envelope = 0, sk: Uint8Array = k1SecretKey()) {
    super();
    this.sk = sk;
    this.key = { arm: 'k1', pk: k1PublicKey(sk), envelope };
  }

  authorise(self: Bytes32, record: GrantRecord, call: GrantCall): K1GrantAuthorisation {
    const h = sha256(grantChallengePreimage(self, { arm: 'k1', pk: this.key.pk }, record, call));
    return [toRuntimeSecp256k1(this.key.pk), BigInt(this.key.envelope), ...this.openings(), signK1Grant(this.sk, this.key.envelope, h)];
  }
}

export type AnyGrantee = JubjubGrantee | K256Grantee;
