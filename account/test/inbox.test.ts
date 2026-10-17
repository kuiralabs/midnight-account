// MIP-0012 section 6.4: an InboxEntry opens to the coin it sealed, under the
// account's secret only, and a reader skips what it cannot open.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { INBOX_ENTRY_BYTES, accountEncryptionKeyPair, openInboxEntry, sealInboxEntry } from '../src/index.ts';

const coin = { nonce: new Uint8Array(randomBytes(32)), color: new Uint8Array(32).fill(0x33), value: (1n << 127n) + 12345n };

describe('InboxEntry', () => {
  const account = accountEncryptionKeyPair();
  const entry = sealInboxEntry(account.public, coin);

  it('is the fixed container: version 1, suite 1, 192 bytes, zero padding', () => {
    assert.equal(entry.length, INBOX_ENTRY_BYTES);
    assert.deepEqual([entry[0], entry[1]], [1, 1]);
    assert.deepEqual(entry.subarray(142), new Uint8Array(50));
  });

  it('opens to the sealed coin under the account secret', () => {
    assert.deepEqual(openInboxEntry(account.secret, entry), coin);
  });

  it('does not open under another secret', () => {
    assert.equal(openInboxEntry(accountEncryptionKeyPair().secret, entry), undefined);
  });

  it('is skipped when a byte of the ciphertext or the header is changed', () => {
    const tampered = entry.slice();
    tampered[100] ^= 1;
    assert.equal(openInboxEntry(account.secret, tampered), undefined);
    const otherSuite = entry.slice();
    otherSuite[1] = 2;
    assert.equal(openInboxEntry(account.secret, otherSuite), undefined);
  });

  it('is skipped when its ephemeral key is of low order, as a hostile deposit may write it', () => {
    for (const lowOrder of [new Uint8Array(32), Uint8Array.of(1, ...new Uint8Array(31))]) {
      const hostile = entry.slice();
      hostile.set(lowOrder, 2);
      assert.equal(openInboxEntry(account.secret, hostile), undefined);
    }
  });

  it('ignores the padding', () => {
    const padded = entry.slice();
    padded[150] = 0xff;
    assert.deepEqual(openInboxEntry(account.secret, padded), coin);
  });

  it('seals with a fresh ephemeral key each time', () => {
    assert.notDeepEqual(sealInboxEntry(account.public, coin).subarray(2, 34), entry.subarray(2, 34));
  });
});
