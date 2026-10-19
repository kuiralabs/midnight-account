// The byte encoding every scoped-grant preimage uses (draft MIP, section 4.3):
// SHA-256 over the raw concatenation of fixed-width elements, integers
// little-endian at their Compact width, Booleans as one byte, tags as ASCII
// zero-padded on the right.

import { createHash } from 'node:crypto';

// A 32-byte value: a hash, a coordinate, a key, an address.
export type Bytes32 = Uint8Array;

export const BYTES32 = 32;

// `bytes` unchanged when it is `width` bytes long; a wrong width is an error,
// named after the element it was meant to be.
export const fixedWidth = (width: number, bytes: Uint8Array, name: string): Uint8Array => {
  if (bytes.length !== width) throw new Error(`${name} must be ${width} bytes, got ${bytes.length}`);
  return bytes;
};

export const bytes32 = (bytes: Uint8Array, name: string): Bytes32 => fixedWidth(BYTES32, bytes, name);

export const sha256 = (data: Uint8Array): Uint8Array => new Uint8Array(createHash('sha256').update(data).digest());

export const concat = (...parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

export const hexOf = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

// Buffer's own hex decoder stops silently at the first bad character, so the
// shape is checked first. The value is never repeated in the refusal: what is
// parsed is often a secret.
export const fromHex = (hex: string, length: number): Uint8Array => {
  if (!/^([0-9a-f]{2})*$/.test(hex)) throw new Error(`not lowercase hex (${hex.length} characters, expected ${length * 2})`);
  const bytes = new Uint8Array(Buffer.from(hex, 'hex'));
  if (bytes.length !== length) throw new Error(`expected ${length} bytes, got ${bytes.length}`);
  return bytes;
};

const ENCODER = new TextEncoder();

// The ASCII bytes of `text`; a non-ASCII character is an error, since no
// recipe admits one.
export const ascii = (text: string): Uint8Array => {
  if (/[^\x00-\x7f]/.test(text)) throw new Error(`not ASCII: ${text}`);
  return ENCODER.encode(text);
};

// `pad(N, s)`: the ASCII bytes of `s`, zero-padded on the right to N bytes.
// A tag longer than N is invalid, never truncated.
export const pad = (width: number, text: string): Uint8Array => {
  const bytes = ascii(text);
  if (bytes.length > width) throw new Error(`tag of ${bytes.length} bytes does not fit ${width}: ${text}`);
  const out = new Uint8Array(width);
  out.set(bytes);
  return out;
};

// An unsigned integer, little-endian, at `width` bytes; out of range is an error.
export const littleEndianBytes = (value: bigint, width: number): Uint8Array => {
  if (value < 0n || value >= 1n << BigInt(8 * width)) throw new Error(`${value} does not fit ${width} bytes`);
  const out = new Uint8Array(width);
  for (let i = 0; i < width; i++) out[i] = Number((value >> BigInt(8 * i)) & 0xffn);
  return out;
};

// `int_le(x)`: the integer whose little-endian encoding is `x`.
export const littleEndian = (bytes: Uint8Array): bigint => bytes.reduceRight((acc, byte) => (acc << 8n) | BigInt(byte), 0n);

export const u8 = (value: number): Uint8Array => littleEndianBytes(BigInt(value), 1);
export const u32 = (value: bigint): Uint8Array => littleEndianBytes(value, 4);
export const u64 = (value: bigint): Uint8Array => littleEndianBytes(value, 8);
export const u128 = (value: bigint): Uint8Array => littleEndianBytes(value, 16);

// `flag(b)`: one byte, 0x01 for true and 0x00 for false.
export const flag = (value: boolean): Uint8Array => Uint8Array.of(value ? 1 : 0);
