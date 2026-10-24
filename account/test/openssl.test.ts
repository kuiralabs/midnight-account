// The library's crypto runs on noble; here it is checked against OpenSSL,
// behind node:crypto, an independent stack: X25519 agrees, every sealed form
// the library makes opens on OpenSSL, and a k1 signature verifies on one
// exactly when it verifies on the other, both forms of `s` included.
// (test/sealedVectors.test.ts checks the other direction, OpenSSL's seals
// opened by the library.)

import assert from 'node:assert/strict';
import { createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, hkdfSync, randomBytes, verify } from 'node:crypto';
import { describe, it } from 'node:test';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import {
  INBOX_ENTRY_BYTES,
  type Point,
  k1PublicKey,
  k1SecretKey,
  sealInboxEntry,
  sealMailbox,
  sealOwnerSecret,
  sealView,
  signK1Digest,
  verifyK1Message,
  x25519KeyPair,
  x25519PublicOf,
  x25519Shared,
} from '../src/index.ts';

const SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
const privateKey = (raw: Uint8Array) => createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, raw]), format: 'der', type: 'pkcs8' });
const opensslPublicOf = (raw: Uint8Array): Buffer => createPublicKey(privateKey(raw)).export({ format: 'der', type: 'spki' }).subarray(-32);
const opensslShared = (secret: Uint8Array, peer: Uint8Array): Buffer =>
  diffieHellman({ privateKey: privateKey(secret), publicKey: createPublicKey({ key: Buffer.concat([SPKI_PREFIX, peer]), format: 'der', type: 'spki' }) });

const ROUNDS = 16;

// Opens header || ephemeral || nonce || tag || ciphertext on OpenSSL.
const opensslOpen = (secret: Uint8Array, sealed: Uint8Array, headerBytes: number, ciphertextBytes: number, info: Uint8Array, associatedData: (ephemeral: Uint8Array) => Uint8Array): Buffer => {
  const ephemeral = sealed.subarray(headerBytes, headerBytes + 32);
  const nonce = sealed.subarray(headerBytes + 32, headerBytes + 44);
  const tag = sealed.subarray(headerBytes + 44, headerBytes + 60);
  const key = Buffer.from(hkdfSync('sha256', opensslShared(secret, ephemeral), Buffer.alloc(0), info, 32));
  const decipher = createDecipheriv('aes-256-gcm', key, nonce).setAAD(associatedData(ephemeral));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(sealed.subarray(headerBytes + 60, headerBytes + 60 + ciphertextBytes)), decipher.final()]);
};

describe('X25519, against OpenSSL', () => {
  it('gives the same public keys and shared secrets, for secrets as drawn and unclamped', () => {
    for (let round = 0; round < ROUNDS; round++) {
      const a = new Uint8Array(randomBytes(32));
      const b = x25519KeyPair();
      assert.equal(Buffer.from(x25519PublicOf(a)).toString('hex'), opensslPublicOf(a).toString('hex'));
      assert.equal(Buffer.from(b.public).toString('hex'), opensslPublicOf(b.secret).toString('hex'));
      assert.equal(Buffer.from(x25519Shared(a, b.public) ?? []).toString('hex'), opensslShared(b.secret, x25519PublicOf(a)).toString('hex'));
    }
  });
});

describe('the sealed forms the library makes', () => {
  const recipient = x25519KeyPair();
  const account = new Uint8Array(randomBytes(32));
  const grantId = new Uint8Array(randomBytes(32));
  const secret = new Uint8Array(randomBytes(32));
  const ascii = (text: string): Buffer => Buffer.from(text, 'ascii');
  const header = (...bytes: number[]) => Buffer.from(bytes);

  it('open on OpenSSL: an InboxEntry', () => {
    const coin = { nonce: new Uint8Array(randomBytes(32)), color: new Uint8Array(randomBytes(32)), value: 2n ** 100n + 3n };
    const plaintext = opensslOpen(recipient.secret, sealInboxEntry(recipient.public, coin), 2, 80, ascii('midnight:custody:inbox:v1'), () => header(1, 1));
    assert.deepEqual(plaintext, Buffer.concat([coin.nonce, coin.color, Buffer.from((2n ** 100n + 3n).toString(16).padStart(32, '0'), 'hex')]));
  });

  it('open on OpenSSL: a GrantViewSeal', () => {
    const seal = sealView(recipient.public, grantId, account, secret);
    const plaintext = opensslOpen(recipient.secret, seal, 2, 32, Buffer.concat([ascii('midnight:account:grant:view:v1'), grantId]), (ephemeral) => Buffer.concat([header(1, 1), ephemeral, grantId, account]));
    assert.deepEqual(plaintext, Buffer.from(secret));
  });

  it('open on OpenSSL: both parts of a grant mailbox message', () => {
    const message = { salt: new Uint8Array(32).fill(1), object: { color: new Uint8Array(32), recipientKind: 0, recipient: new Uint8Array(32), maxCoinValue: 5n }, rpIdHash: new Uint8Array(32).fill(2), encSecret: secret } as const;
    const entries = sealMailbox(recipient.public, grantId, account, message);
    const plaintext = Buffer.concat(
      entries.map((entry) => {
        assert.equal(entry.length, INBOX_ENTRY_BYTES);
        return opensslOpen(recipient.secret, entry, 3, INBOX_ENTRY_BYTES - 63, Buffer.concat([ascii('kuiralabs:grant:mailbox:v1'), grantId]), (ephemeral) =>
          Buffer.concat([entry.subarray(0, 3), ephemeral, grantId, account]),
        );
      }),
    );
    assert.deepEqual(plaintext.subarray(0, 32), Buffer.from(message.salt));
    assert.deepEqual(plaintext.subarray(145, 177), Buffer.from(secret));
  });

  it('open on OpenSSL: an owner-device message', () => {
    const [entry, ...rest] = sealOwnerSecret(recipient.public, account, secret);
    assert.equal(rest.length, 0);
    assert.ok(entry !== undefined);
    const plaintext = opensslOpen(recipient.secret, entry, 3, INBOX_ENTRY_BYTES - 63, Buffer.concat([ascii('kuiralabs:owner:mailbox:v1'), recipient.public]), (ephemeral) =>
      Buffer.concat([entry.subarray(0, 3), ephemeral, recipient.public, account]),
    );
    assert.deepEqual(plaintext.subarray(0, 33), Buffer.concat([header(1), secret]));
  });
});

describe('k1 verification, against OpenSSL', () => {
  const N = secp256k1.Point.CURVE().n;
  const big = (value: bigint): Buffer => Buffer.from(value.toString(16).padStart(64, '0'), 'hex');
  const opensslVerify = (pk: Point, message: Uint8Array, r: bigint, s: bigint): boolean => {
    const key = createPublicKey({ key: { kty: 'EC', crv: 'secp256k1', x: big(pk.x).toString('base64url'), y: big(pk.y).toString('base64url') }, format: 'jwk' });
    return verify('sha256', message, { key, dsaEncoding: 'ieee-p1363' }, Buffer.concat([big(r), big(s)]));
  };
  const sha256 = (message: Uint8Array): Uint8Array => new Uint8Array(createHash('sha256').update(message).digest());

  it('agrees on the low-S form, the high-S form, and a signature for another message', () => {
    for (let round = 0; round < ROUNDS; round++) {
      const sk = k1SecretKey();
      const pk = k1PublicKey(sk);
      const message = new Uint8Array(randomBytes(77));
      const { r, s } = signK1Digest(sk, sha256(message));
      const other = new Uint8Array(randomBytes(77));
      for (const [signed, signature, verifies] of [
        [message, { r, s }, true],
        [message, { r, s: N - s }, true],
        [other, { r, s }, false],
      ] as const) {
        assert.equal(verifyK1Message(pk, signed, signature), verifies);
        assert.equal(opensslVerify(pk, signed, signature.r, signature.s), verifies);
      }
    }
  });

  it('verifies nothing with r or s outside [1, n), and refuses a key off the curve', () => {
    const sk = k1SecretKey();
    const pk = k1PublicKey(sk);
    const message = new Uint8Array(randomBytes(32));
    const { r, s } = signK1Digest(sk, sha256(message));
    for (const signature of [{ r: 0n, s }, { r, s: 0n }, { r: r + N, s }, { r, s: N }]) assert.equal(verifyK1Message(pk, message, signature), false);
    assert.throws(() => verifyK1Message({ x: pk.x, y: pk.y + 1n }, message, { r, s }), /not on the curve/);
  });
});
