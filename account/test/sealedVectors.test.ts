// The fixed vectors for the four sealed forms (test/fixtures/sealed-forms-v1.json),
// built on node:crypto by scripts/sealedVectors.ts: the file is what the
// script generates, and the library, which seals and opens on noble, opens
// every vector to the inputs it was built from. Regenerate with
// `node scripts/sealedVectors.ts --write`.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { VECTORS_PATH, sealedVectors, sealedVectorsJson } from '../scripts/sealedVectors.ts';
import { fromHex, hexOf, openInboxEntry, openMailbox, openOwnerMessages, openView, readKeyAttestationBytes, x25519PublicOf } from '../src/index.ts';

const bytes = (hex: string): Uint8Array => fromHex(hex, hex.length / 2);
const vectors = sealedVectors();
const readSecret = bytes(vectors.recipient.secret);
const account = bytes(vectors.account);
const grantId = bytes(vectors.grantId);
const EPHEMERAL_AT = { inbox: 2, viewSeal: 2, mailbox: 3 };
const ephemeralIn = (sealed: string, at: number): string => sealed.slice(2 * at, 2 * (at + 32));

describe('the sealed-form vectors', () => {
  it('are the file the script generates', () => {
    assert.equal(readFileSync(VECTORS_PATH, 'utf8'), sealedVectorsJson());
  });

  it("name the recipient's public key and each ephemeral key as X25519 of their secrets", () => {
    assert.equal(hexOf(x25519PublicOf(readSecret)), vectors.recipient.public);
    assert.equal(ephemeralIn(vectors.inbox.entry, EPHEMERAL_AT.inbox), hexOf(x25519PublicOf(bytes(vectors.inbox.ephemeralSecret))));
    assert.equal(ephemeralIn(vectors.viewSeal.seal, EPHEMERAL_AT.viewSeal), hexOf(x25519PublicOf(bytes(vectors.viewSeal.ephemeralSecret))));
    for (const { entries, ephemeralSecret } of [vectors.grantMailbox, vectors.ownerMailbox, vectors.ownerDevice]) {
      for (const entry of entries) assert.equal(ephemeralIn(entry, EPHEMERAL_AT.mailbox), hexOf(x25519PublicOf(bytes(ephemeralSecret))));
    }
  });

  it('open, as an InboxEntry, to the coin sealed', () => {
    const coin = openInboxEntry(readSecret, bytes(vectors.inbox.entry));
    assert.ok(coin !== undefined);
    assert.deepEqual({ nonce: hexOf(coin.nonce), color: hexOf(coin.color), value: coin.value.toString() }, vectors.inbox.coin);
  });

  it('open, as a GrantViewSeal, to the account encryption secret', () => {
    const secret = openView(readSecret, grantId, account, bytes(vectors.viewSeal.seal));
    assert.ok(secret !== undefined);
    assert.equal(hexOf(secret), vectors.viewSeal.encSecret);
  });

  it('open, as the grant mailbox, to the message in its two parts', () => {
    const [message, ...others] = openMailbox(readSecret, grantId, account, vectors.grantMailbox.entries.map(bytes));
    assert.equal(others.length, 0);
    assert.ok(message !== undefined && message.caller !== undefined);
    const expected = vectors.grantMailbox.message;
    assert.deepEqual(
      {
        salt: hexOf(message.salt),
        color: hexOf(message.object.color),
        recipientKind: message.object.recipientKind,
        recipient: hexOf(message.object.recipient),
        maxCoinValue: message.object.maxCoinValue.toString(),
        rpIdHash: hexOf(message.rpIdHash),
        encSecret: hexOf(message.encSecret),
        caller: hexOf(message.caller),
      },
      expected,
    );
  });

  it('open, as the owner-device mailbox, to the secret it carries', () => {
    const messages = openOwnerMessages(readSecret, account, vectors.ownerMailbox.entries.map(bytes));
    assert.deepEqual(
      messages.map((message) => (message.kind === 'secret' ? hexOf(message.secret) : message.kind)),
      [vectors.ownerMailbox.secret],
    );
  });

  it("open, as the owner-device mailbox's third kind, to a device's attested read key", () => {
    const messages = openOwnerMessages(readSecret, account, vectors.ownerDevice.entries.map(bytes));
    assert.equal(messages.length, 1);
    const [message] = messages;
    assert.ok(message !== undefined && message.kind === 'device');
    assert.equal(hexOf(readKeyAttestationBytes(message.attestation)), vectors.ownerDevice.attestation);
  });

  it('open to nothing under another account or grant', () => {
    const other = new Uint8Array(32).fill(7);
    assert.equal(openView(readSecret, other, account, bytes(vectors.viewSeal.seal)), undefined);
    assert.equal(openMailbox(readSecret, grantId, other, vectors.grantMailbox.entries.map(bytes)).length, 0);
    assert.equal(openOwnerMessages(readSecret, other, vectors.ownerMailbox.entries.map(bytes)).length, 0);
  });
});
