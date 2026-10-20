// The owner-device mailbox: what one owner device seals in the account's
// inbox to another's read key. After a rotation, the account's new secret; on
// an issue, the grant's view (its read key and the private fields of its
// scope), so the other device can re-seal to the grant and revoke it. Each
// opens only with that read key, on that account; a grantee's mailbox reader
// and a coin reader pass them by; and a device takes a secret only if its
// public key is enc_key, and a grant's view only if it opens the record's
// commitments, so a message anyone forged is noise.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { INBOX_ENTRY_BYTES } from '../src/account/recipes.ts';
import { sha256 } from '../src/crypto/bytes.ts';
import { x25519KeyPair, x25519PublicOf } from '../src/crypto/x25519.ts';
import { openMailbox } from '../src/grants/mailbox.ts';
import { NO_CALLER, callerCommitOf, objectCommitPreimage, rpCommitPreimage } from '../src/grants/recipes.ts';
import { readPkHash } from '../src/grants/viewSeal.ts';
import { type OwnerGrantView, currentSecretFrom, grantViewsFrom, openOwnerMessages, sealOwnerGrant, sealOwnerSecret } from '../src/grants/ownerMailbox.ts';

const ACCOUNT = new Uint8Array(32).fill(0xab);
const OTHER_ACCOUNT = new Uint8Array(32).fill(0xcd);

const VIEW: OwnerGrantView = {
  grantId: new Uint8Array(32).fill(0x11),
  slot: 3,
  readPk: x25519KeyPair().public,
  salt: new Uint8Array(32).fill(0x22),
  object: { color: new Uint8Array(32), recipientKind: 3, recipient: new Uint8Array(32).fill(0x33), maxCoinValue: 2_000_000n },
  rpIdHash: new Uint8Array(32),
};
// What the grant's record on chain commits to.
const ANCHOR = {
  objectCommit: sha256(objectCommitPreimage(VIEW.salt, VIEW.object)),
  rpCommit: sha256(rpCommitPreimage(VIEW.salt, VIEW.rpIdHash)),
  callerCommit: NO_CALLER,
  readPkHash: readPkHash(VIEW.readPk),
};

describe("the owner-device mailbox's secrets", () => {
  it('are one inbox entry each, opened with the device\'s read key on the account', () => {
    const device = x25519KeyPair();
    const secret = x25519KeyPair().secret;
    const entries = sealOwnerSecret(device.public, ACCOUNT, secret);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.length, INBOX_ENTRY_BYTES);
    assert.deepEqual(openOwnerMessages(device.secret, ACCOUNT, entries), [{ kind: 'secret', secret }]);
  });

  it('open with no other read key, and on no other account', () => {
    const device = x25519KeyPair();
    const entries = sealOwnerSecret(device.public, ACCOUNT, x25519KeyPair().secret);
    assert.deepEqual(openOwnerMessages(x25519KeyPair().secret, ACCOUNT, entries), []);
    assert.deepEqual(openOwnerMessages(device.secret, OTHER_ACCOUNT, entries), []);
  });

  it("are passed by a grantee's mailbox reader", () => {
    const device = x25519KeyPair();
    const entries = [...sealOwnerSecret(device.public, ACCOUNT, x25519KeyPair().secret), ...sealOwnerGrant(device.public, ACCOUNT, VIEW)];
    assert.deepEqual(openMailbox(device.secret, VIEW.grantId, ACCOUNT, entries), []);
  });

  it("give the newest secret whose public key is the account's enc_key, and nothing forged", () => {
    const device = x25519KeyPair();
    const [old, current, forged] = [x25519KeyPair(), x25519KeyPair(), x25519KeyPair()];
    const entries = [old, current, forged].flatMap((pair) => sealOwnerSecret(device.public, ACCOUNT, pair.secret));
    assert.deepEqual(currentSecretFrom(device.secret, ACCOUNT, entries, current.public), current.secret);
    assert.deepEqual(currentSecretFrom(device.secret, ACCOUNT, entries, old.public), old.secret);
    assert.equal(currentSecretFrom(device.secret, ACCOUNT, entries, x25519KeyPair().public), undefined);
    assert.deepEqual(x25519PublicOf(current.secret), current.public);
  });
});

describe("the owner-device mailbox's grant views", () => {
  it('open whole with the device\'s read key, in two inbox entries', () => {
    const device = x25519KeyPair();
    const entries = sealOwnerGrant(device.public, ACCOUNT, VIEW);
    assert.equal(entries.length, 2);
    assert.deepEqual(openOwnerMessages(device.secret, ACCOUNT, entries), [{ kind: 'grant', view: VIEW }]);
  });

  it("are taken only where they open the grant record's commitments", () => {
    const device = x25519KeyPair();
    const forged = { ...VIEW, salt: new Uint8Array(32).fill(0x44) };
    const entries = [...sealOwnerGrant(device.public, ACCOUNT, VIEW), ...sealOwnerGrant(device.public, ACCOUNT, forged)];
    const anchorOf = (grantId: Uint8Array) => (Buffer.from(grantId).equals(Buffer.from(VIEW.grantId)) ? ANCHOR : undefined);
    assert.deepEqual(grantViewsFrom(device.secret, ACCOUNT, entries, anchorOf), [VIEW]);
    assert.deepEqual(grantViewsFrom(device.secret, ACCOUNT, entries, () => undefined), []);
  });

  it('carry a pinned caller, taken only where the record commits to it', () => {
    const device = x25519KeyPair();
    const pinned: OwnerGrantView = { ...VIEW, caller: new Uint8Array(32).fill(0x5e) };
    const entries = sealOwnerGrant(device.public, ACCOUNT, pinned);
    assert.deepEqual(openOwnerMessages(device.secret, ACCOUNT, entries), [{ kind: 'grant', view: pinned }]);
    const pinnedAnchor = { ...ANCHOR, callerCommit: callerCommitOf(VIEW.salt, pinned.caller) };
    assert.deepEqual(grantViewsFrom(device.secret, ACCOUNT, entries, () => pinnedAnchor), [pinned]);
    assert.deepEqual(grantViewsFrom(device.secret, ACCOUNT, entries, () => ANCHOR), []);
    assert.deepEqual(grantViewsFrom(device.secret, ACCOUNT, sealOwnerGrant(device.public, ACCOUNT, VIEW), () => pinnedAnchor), []);
  });
});
