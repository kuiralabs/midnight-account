// Bytes given as hex: a malformed value is refused without being repeated,
// since what is parsed is often a secret (a device or grantee key from a
// caller or a record).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { asciiText, base64Of, base64UrlOf, fromBase64, fromBase64Url, fromHex, utf8Bytes, utf8Text } from '../src/crypto/bytes.ts';

describe('bytes as hex', () => {
  it('are read back at the length asked for', () => {
    assert.deepEqual(fromHex('00ff', 2), new Uint8Array([0, 255]));
  });

  it('are refused when not lowercase hex, without repeating the value', () => {
    const secret = `0x${'ab'.repeat(32)}`;
    assert.throws(() => fromHex(secret, 32), (error: Error) => /not lowercase hex/.test(error.message) && !error.message.includes('abab'));
  });

  it('are refused at another length, saying both', () => {
    assert.throws(() => fromHex('00', 32), /expected 32 bytes, got 1/);
  });
});

describe('bytes as base64 and base64url', () => {
  const lengths = Array.from({ length: 70 }, (_, length) => length);
  const sample = (length: number): Uint8Array => Uint8Array.from({ length }, (_, i) => (i * 151 + length * 7) & 0xff);

  it('encode as RFC 4648 does: padded base64, unpadded base64url', () => {
    for (const length of lengths) {
      const bytes = sample(length);
      assert.equal(base64Of(bytes), Buffer.from(bytes).toString('base64'));
      assert.equal(base64UrlOf(bytes), Buffer.from(bytes).toString('base64url'));
    }
  });

  it('read back, base64 with or without its padding', () => {
    for (const length of lengths) {
      const bytes = sample(length);
      assert.deepEqual(fromBase64(base64Of(bytes)), bytes);
      assert.deepEqual(fromBase64(base64Of(bytes).replace(/=+$/, '')), bytes);
      assert.deepEqual(fromBase64Url(base64UrlOf(bytes)), bytes);
    }
  });

  it('are refused with a character outside the alphabet, a stray character, or trailing bits set', () => {
    assert.throws(() => fromBase64Url('ab!c'), /outside the alphabet/);
    assert.throws(() => fromBase64Url('ab+c'), /outside the alphabet/);
    assert.throws(() => fromBase64('ab-c'), /outside the alphabet/);
    assert.throws(() => fromBase64('abcde'), /stray character/);
    assert.throws(() => fromBase64Url('YR'), /trailing bits/);
  });
});

describe('bytes as text', () => {
  it('are ASCII only below 0x80, and UTF-8 only when well formed', () => {
    assert.equal(asciiText(Uint8Array.of(0x61, 0x7f)), 'a\x7f');
    assert.throws(() => asciiText(Uint8Array.of(0xe1)), /not ASCII/);
    assert.equal(utf8Text(utf8Bytes('é€')), 'é€');
    assert.throws(() => utf8Text(Uint8Array.of(0xc3)));
  });
});
