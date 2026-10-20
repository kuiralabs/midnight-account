// The owner-device mailbox: the account's current encryption secret, sealed
// in the account's inbox to another owner device's read key after a
// rotation. It opens only with that read key, on that account; a grantee's
// mailbox reader and a coin reader pass it by; and a device takes only a
// secret whose public key is the account's enc_key, so a message anyone
// forged is noise.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { INBOX_ENTRY_BYTES } from '../src/account/recipes.ts';
import { x25519KeyPair, x25519PublicOf } from '../src/crypto/x25519.ts';
import { openMailbox } from '../src/grants/mailbox.ts';
import { currentSecretFrom, openOwnerSecrets, sealOwnerSecret } from '../src/grants/ownerMailbox.ts';

const ACCOUNT = new Uint8Array(32).fill(0xab);
const OTHER_ACCOUNT = new Uint8Array(32).fill(0xcd);

describe('the owner-device mailbox', () => {
  it('is one inbox entry, opened with the device\'s read key on the account', () => {
    const device = x25519KeyPair();
    const secret = x25519KeyPair().secret;
    const entry = sealOwnerSecret(device.public, ACCOUNT, secret);
    assert.equal(entry.length, INBOX_ENTRY_BYTES);
    assert.deepEqual(openOwnerSecrets(device.secret, ACCOUNT, [entry]), [secret]);
  });

  it('opens with no other read key, and on no other account', () => {
    const device = x25519KeyPair();
    const entry = sealOwnerSecret(device.public, ACCOUNT, x25519KeyPair().secret);
    assert.deepEqual(openOwnerSecrets(x25519KeyPair().secret, ACCOUNT, [entry]), []);
    assert.deepEqual(openOwnerSecrets(device.secret, OTHER_ACCOUNT, [entry]), []);
  });

  it("is passed by a grantee's mailbox reader, and a grant's message by it", () => {
    const device = x25519KeyPair();
    const entry = sealOwnerSecret(device.public, ACCOUNT, x25519KeyPair().secret);
    assert.deepEqual(openMailbox(device.secret, new Uint8Array(32).fill(1), ACCOUNT, [entry]), []);
  });

  it("gives the newest secret whose public key is the account's enc_key, and nothing forged", () => {
    const device = x25519KeyPair();
    const old = x25519KeyPair();
    const current = x25519KeyPair();
    const forged = x25519KeyPair();
    const entries = [old, current, forged].map((pair) => sealOwnerSecret(device.public, ACCOUNT, pair.secret));
    assert.deepEqual(currentSecretFrom(device.secret, ACCOUNT, entries, current.public), current.secret);
    assert.deepEqual(currentSecretFrom(device.secret, ACCOUNT, entries, old.public), old.secret);
    assert.equal(currentSecretFrom(device.secret, ACCOUNT, entries, x25519KeyPair().public), undefined);
    assert.deepEqual(x25519PublicOf(current.secret), current.public);
  });
});
