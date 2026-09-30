// Grants draft section 8: a GrantViewSeal opens to the account encryption
// secret only under the read key, grant and account it was sealed for; a
// read_pk must be a canonical encoding of a point outside the small subgroup.

import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  GRANT_VIEW_SEAL_BYTES,
  INBOX_ENTRY_BYTES,
  littleEndianBytes,
  openView,
  readPkHash,
  readPkRefusal,
  sealView,
  viewMatchesEncKey,
  x25519KeyPair,
  x25519PrivateKey,
  x25519Shared,
} from '../src/index.ts';

const P = 2n ** 255n - 19n;
const fresh = (): Uint8Array => new Uint8Array(randomBytes(32));
const u = (value: bigint): Uint8Array => littleEndianBytes(value, 32);

// The canonical low-order u-coordinates (RFC 7748 section 5).
const LOW_ORDER = [
  0n,
  1n,
  325606250916557431795983626356110631294008115727848805560023387167927233504n,
  39382357235489614581723060781553021112529911719440698176882885853963445705823n,
  P - 1n,
];

describe('GrantViewSeal v1', () => {
  const read = x25519KeyPair();
  const account = x25519KeyPair();
  const grantId = fresh();
  const address = fresh();
  const seal = sealView(read.public, grantId, address, account.secret);

  it('is the fixed container: version 1, suite 1, 94 bytes', () => {
    assert.equal(seal.length, GRANT_VIEW_SEAL_BYTES);
    assert.deepEqual([seal[0], seal[1]], [1, 1]);
  });

  it('opens to the account encryption secret under the read secret, grant and account', () => {
    assert.deepEqual(openView(read.secret, grantId, address, seal), account.secret);
  });

  it('does not open for another grant, another account or another read secret', () => {
    assert.equal(openView(read.secret, fresh(), address, seal), undefined);
    assert.equal(openView(read.secret, grantId, fresh(), seal), undefined);
    assert.equal(openView(x25519KeyPair().secret, grantId, address, seal), undefined);
  });

  it('does not open when the ephemeral key, the ciphertext or the suite is changed', () => {
    for (const offset of [5, 80]) {
      const tampered = seal.slice();
      tampered[offset] ^= 1;
      assert.equal(openView(read.secret, grantId, address, tampered), undefined);
    }
    const otherSuite = seal.slice();
    otherSuite[1] = 2;
    assert.equal(openView(read.secret, grantId, address, otherSuite), undefined);
  });

  it('checks the length before the version, so an InboxEntry is never read as a seal', () => {
    const entryShaped = new Uint8Array(INBOX_ENTRY_BYTES);
    entryShaped.set(seal);
    assert.equal(openView(read.secret, grantId, address, entryShaped), undefined);
  });

  it('delivers a secret the dApp can check against enc_key', () => {
    const opened = openView(read.secret, grantId, address, seal);
    assert.ok(opened !== undefined);
    assert.equal(viewMatchesEncKey(opened, account.public), true);
    assert.equal(viewMatchesEncKey(opened, x25519KeyPair().public), false);
  });
});

describe('read_pk', () => {
  it('stores as its SHA-256', () => {
    const { public: readPk } = x25519KeyPair();
    assert.deepEqual(readPkHash(readPk), new Uint8Array(createHash('sha256').update(readPk).digest()));
  });

  it('admits a fresh key', () => {
    assert.equal(readPkRefusal(x25519KeyPair().public), undefined);
  });

  it('refuses a non-canonical encoding: the top bit set, or u not below p', () => {
    const topBit = x25519KeyPair().public.slice();
    topBit[31] |= 0x80;
    assert.match(readPkRefusal(topBit) ?? '', /top bit/);
    assert.match(readPkRefusal(u(P)) ?? '', /not below p/);
    assert.match(readPkRefusal(u(P + 9n)) ?? '', /not below p/);
  });

  it('refuses every canonical low-order point, each of which gives no shared secret', () => {
    const probe = x25519PrivateKey(x25519KeyPair().secret);
    for (const value of LOW_ORDER) {
      assert.match(readPkRefusal(u(value)) ?? '', /low order/);
      assert.equal(x25519Shared(probe, u(value)), undefined);
    }
  });

  it('is refused by sealView when it is of low order', () => {
    assert.throws(() => sealView(u(1n), fresh(), fresh(), x25519KeyPair().secret), /invalid_request/);
  });
});
