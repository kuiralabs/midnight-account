// Bytes given as hex: a malformed value is refused without being repeated,
// since what is parsed is often a secret (a device or grantee key from a
// caller or a record).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fromHex } from '../src/crypto/bytes.ts';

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
