// The byte encoding every scoped-grant preimage uses (draft MIP, section 4.3):
// SHA-256 over the raw concatenation of fixed-width elements, integers
// little-endian at their Compact width, Booleans as one byte, tags as ASCII
// zero-padded on the right.

import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, randomBytes as nobleRandomBytes } from '@noble/hashes/utils.js';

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

export const sha256 = (data: Uint8Array): Uint8Array => nobleSha256(data);

// `length` bytes from the platform's CSPRNG (`crypto.getRandomValues`).
export const randomBytes = (length: number): Uint8Array => nobleRandomBytes(length);

export const concat = (...parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

export const hexOf = (bytes: Uint8Array): string => bytesToHex(bytes);

export const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, i) => byte === b[i]);

// Lowercase only, checked first. The value is never repeated in the refusal:
// what is parsed is often a secret.
export const fromHex = (hex: string, length: number): Uint8Array => {
  if (!/^([0-9a-f]{2})*$/.test(hex)) throw new Error(`not lowercase hex (${hex.length} characters, expected ${length * 2})`);
  const bytes = hexToBytes(hex);
  if (bytes.length !== length) throw new Error(`expected ${length} bytes, got ${bytes.length}`);
  return bytes;
};

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder('utf-8', { fatal: true });

// The text of UTF-8 `bytes`; malformed UTF-8 is an error.
export const utf8Text = (bytes: Uint8Array): string => DECODER.decode(bytes);
export const utf8Bytes = (text: string): Uint8Array => ENCODER.encode(text);

// The text of ASCII `bytes`; a byte above 0x7f is an error, never folded
// onto an ASCII character.
export const asciiText = (bytes: Uint8Array): string => {
  if (bytes.some((byte) => byte > 0x7f)) throw new Error('not ASCII');
  return String.fromCharCode(...bytes);
};

// Base64 (RFC 4648 section 4, padded) and base64url (section 5, unpadded),
// decoded strictly: a character outside the alphabet is an error, not
// skipped. Standard base64 is read with or without its padding.
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const PAD = '=';

const encodeWith = (alphabet: string, bytes: Uint8Array, padded: boolean): string => {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const chunk = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    const sextets = Math.min(4, Math.ceil(((bytes.length - i) * 8) / 6));
    for (let j = 0; j < sextets; j++) out += alphabet[(chunk >> (18 - 6 * j)) & 0x3f];
    if (padded) out += PAD.repeat(4 - sextets);
  }
  return out;
};

const decodeWith = (alphabet: string, text: string): Uint8Array => {
  if (text.length % 4 === 1) throw new Error('not base64: a stray character');
  const out = new Uint8Array(Math.floor((text.length * 6) / 8));
  let bits = 0;
  let value = 0;
  let at = 0;
  for (const character of text) {
    const sextet = alphabet.indexOf(character);
    if (sextet < 0) throw new Error('not base64: a character outside the alphabet');
    value = (value << 6) | sextet;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (value >> bits) & 0xff;
      value &= (1 << bits) - 1;
    }
  }
  if ((value & ((1 << bits) - 1)) !== 0) throw new Error('not base64: trailing bits set');
  return out;
};

export const base64Of = (bytes: Uint8Array): string => encodeWith(BASE64, bytes, true);
export const fromBase64 = (text: string): Uint8Array => {
  const unpadded = text.length % 4 === 0 ? text.replace(/={1,2}$/, '') : text;
  return decodeWith(BASE64, unpadded);
};
export const base64UrlOf = (bytes: Uint8Array): string => encodeWith(BASE64URL, bytes, false);
export const fromBase64Url = (text: string): Uint8Array => decodeWith(BASE64URL, text);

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
