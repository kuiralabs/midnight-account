// The grant mailbox: a response sealed to a grantee's read key opens only for
// that key, grant and account, survives being read among other inbox entries
// in any order, and is skipped by every coin reader.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  INBOX_ENTRY_BYTES,
  MAILBOX_PARTS,
  type MailboxMessage,
  NO_CALLER,
  accountEncryptionKeyPair,
  callerCommitOf,
  openInboxEntry,
  objectCommitPreimage,
  openMailbox,
  readPkHash,
  rpCommitPreimage,
  sealInboxEntry,
  sealMailbox,
  sha256,
  verifyMailboxMessage,
  x25519KeyPair,
} from '../src/index.ts';

const fresh = (): Uint8Array => new Uint8Array(randomBytes(32));

const message = (): MailboxMessage => ({
  salt: fresh(),
  object: { color: new Uint8Array(32), recipientKind: 2, recipient: fresh(), maxCoinValue: (1n << 127n) + 7n },
  rpIdHash: new Uint8Array(32),
  encSecret: fresh(),
});

describe('the grant mailbox', () => {
  const read = x25519KeyPair();
  const grantId = fresh();
  const account = fresh();
  const sent = message();
  const parts = sealMailbox(read.public, grantId, account, sent);

  it('is two inbox entries of the inbox width, version 2', () => {
    assert.equal(parts.length, MAILBOX_PARTS);
    for (const part of parts) {
      assert.equal(part.length, INBOX_ENTRY_BYTES);
      assert.equal(part[0], 2);
    }
  });

  it('opens to the message under the read secret, grant and account', () => {
    assert.deepEqual(openMailbox(read.secret, grantId, account, parts), [sent]);
  });

  it('opens with its parts in any order, among entries it cannot read', () => {
    const coin = sealInboxEntry(accountEncryptionKeyPair().public, { nonce: fresh(), color: new Uint8Array(32), value: 5n });
    const [first, second] = parts;
    assert.ok(first !== undefined && second !== undefined);
    assert.deepEqual(openMailbox(read.secret, grantId, account, [coin, second, new Uint8Array(INBOX_ENTRY_BYTES), first]), [sent]);
  });

  it('does not open for another grant, another account or another read secret', () => {
    assert.deepEqual(openMailbox(read.secret, fresh(), account, parts), []);
    assert.deepEqual(openMailbox(read.secret, grantId, fresh(), parts), []);
    assert.deepEqual(openMailbox(x25519KeyPair().secret, grantId, account, parts), []);
  });

  it('is incomplete, and skipped, with a part missing or changed', () => {
    const [first, second] = parts;
    assert.ok(first !== undefined && second !== undefined);
    assert.deepEqual(openMailbox(read.secret, grantId, account, [first]), []);
    const tampered = second.slice();
    tampered[100] ^= 1;
    assert.deepEqual(openMailbox(read.secret, grantId, account, [first, tampered]), []);
  });

  it('does not mix the parts of two messages', () => {
    const later = message();
    const laterParts = sealMailbox(read.public, grantId, account, later);
    const [a0, a1] = parts;
    const [b0, b1] = laterParts;
    assert.ok(a0 !== undefined && a1 !== undefined && b0 !== undefined && b1 !== undefined);
    assert.deepEqual(openMailbox(read.secret, grantId, account, [a0, b0, a1, b1]), [sent, later]);
    assert.deepEqual(openMailbox(read.secret, grantId, account, [a0, b1]), []);
  });

  it('is skipped by a coin reader holding the very key it was sealed to', () => {
    // Sealed to the account's own key pair, a part differs from an InboxEntry
    // only in its version byte: that byte alone makes the coin reader skip it.
    const coinAccount = accountEncryptionKeyPair();
    for (const part of sealMailbox(coinAccount.public, grantId, account, sent)) assert.equal(openInboxEntry(coinAccount.secret, part), undefined);
  });
});

describe('a mailbox message, verified', () => {
  const read = x25519KeyPair();
  const accountKey = x25519KeyPair();
  const genuine: MailboxMessage = { ...message(), encSecret: accountKey.secret };
  const anchor = {
    objectCommit: sha256(objectCommitPreimage(genuine.salt, genuine.object)),
    rpCommit: sha256(rpCommitPreimage(genuine.salt, genuine.rpIdHash)),
    callerCommit: NO_CALLER,
    readPkHash: readPkHash(read.public),
    encKey: accountKey.public,
  };

  it('is accepted when the record and the account vouch for every field', () => {
    assert.equal(verifyMailboxMessage(genuine, anchor, read.secret), true);
  });

  it('is refused when forged: another salt, payee or rp_id_hash, a stale secret, or another read key', () => {
    assert.equal(verifyMailboxMessage({ ...genuine, salt: fresh() }, anchor, read.secret), false);
    assert.equal(verifyMailboxMessage({ ...genuine, object: { ...genuine.object, recipient: fresh() } }, anchor, read.secret), false);
    assert.equal(verifyMailboxMessage({ ...genuine, rpIdHash: fresh() }, anchor, read.secret), false);
    assert.equal(verifyMailboxMessage({ ...genuine, encSecret: x25519KeyPair().secret }, anchor, read.secret), false);
    assert.equal(verifyMailboxMessage(genuine, anchor, x25519KeyPair().secret), false);
  });

  it('carries a pinned caller, accepted only where the record commits to that caller', () => {
    const caller = fresh();
    const pinned: MailboxMessage = { ...genuine, caller };
    const pinnedAnchor = { ...anchor, callerCommit: callerCommitOf(genuine.salt, caller) };
    const [grantId, account] = [fresh(), fresh()];
    const parts = sealMailbox(read.public, grantId, account, pinned);
    const [opened] = openMailbox(read.secret, grantId, account, parts);
    assert.deepEqual(opened, pinned);
    assert.equal(verifyMailboxMessage(pinned, pinnedAnchor, read.secret), true);
    assert.equal(verifyMailboxMessage({ ...pinned, caller: fresh() }, pinnedAnchor, read.secret), false, 'another caller');
    assert.equal(verifyMailboxMessage(genuine, pinnedAnchor, read.secret), false, 'no caller, for a pinned record');
    assert.equal(verifyMailboxMessage(pinned, anchor, read.secret), false, 'a caller, for an unpinned record');
  });
});
