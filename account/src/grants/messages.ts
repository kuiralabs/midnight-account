// The off-chain messages between an agent and the owner (grants draft
// section 9): the grant request, which travels as a QR code or a link, and
// the sealed response, the off-chain fallback for the grant mailbox
// (mailbox.ts), which carries the response on chain.
//
// The request's compact form, for a QR code (version 1, or version 2 when it
// names a caller):
//
//   offset  length  field
//   0       1       version = 0x01
//   1       32      account (contract address)
//   33      1       slot
//   34      1       arm: 0 = v1 (JubJub), 1 = k1 (secp256k1)
//   35      1       envelope (k1; 0 on v1)
//   36      64      grantee key: x then y, 32 bytes little-endian each
//   100     32      read_pk
//   132     1       payee kind: 0 = any shielded coin key, 2 = one shielded coin key, 3 = one contract
//   133     32      payee (zero for kind 0)
//   165     32      caller (version 2 only): the contract that must call the
//                   account to spend, never zero (grants draft section 4.5)
//   then    1       client_id length n
//   then    n       client_id, ASCII
//
// A request with no caller is version 1, so every version-1 link still reads.
// The link is `midnight-account:grant-request?r=` and the form, base64url:
// 276 characters with a 16-byte client_id, and up to about 600 with the
// longest one the form admits.


import { type Bytes32, ascii, asciiText, base64UrlOf, bytes32, concat, fromBase64Url, fromHex, hexOf, littleEndian } from '../crypto/bytes.ts';
import type { Arm, Point } from '../crypto/curves.ts';
import { pointCoordinates } from '../crypto/wire.ts';
import { INVALID_REQUEST, InvalidClientId, assertNormalisedClientId } from './clientId.ts';
import { assertEnvelope } from './envelope.ts';
import { type GrantKey, type GrantScope, assertRecipientKind } from './recipes.ts';

// ── The request ─────────────────────────────────────────────────────────────

// Section 4.2's recipient kinds an agent can ask to pay: any shielded coin
// key (0, with a zero payee), one coin key (2), or one contract (3).
export type PayeeKind = 0 | 2 | 3;

// What the agent asks for: its grantee key (arm, point and, on k1, the
// envelope) and read key, the origin it signs as, the slot, and whom it
// wants to pay, and the one contract that must call the account to spend, if
// it asks for that pin.
export type GrantRequest = {
  readonly account: string;
  readonly clientId: string;
  readonly slot: number;
  readonly granteeKey: GrantKey;
  readonly readPk: Bytes32;
  readonly payTo: Bytes32;
  readonly payToKind: PayeeKind;
  readonly caller?: Bytes32;
};

const REQUEST_VERSION = 0x01;
const REQUEST_VERSION_WITH_CALLER = 0x02;
const ARM_CODE: Readonly<Record<Arm, number>> = { v1: 0, k1: 1 };
const COORDINATE_BYTES = 32;
const MAX_CLIENT_ID_BYTES = 255;
export const GRANT_REQUEST_LINK_PREFIX = 'midnight-account:grant-request?r=';

// Links written before the scheme was renamed (midnight-account-chain 0.4.0-rc.0 and
// earlier, and the apps built on it) are still read; only the current scheme is written.
const EARLIER_GRANT_REQUEST_LINK_PREFIX = 'midnight-mandate:grant-request?r=';

// The encoded form after whichever of a link's accepted prefixes it starts with, or undefined.
const linkBody = (link: string, prefixes: readonly string[]): string | undefined => {
  const prefix = prefixes.find((candidate) => link.startsWith(candidate));
  return prefix === undefined ? undefined : link.slice(prefix.length);
};

const ANY_COIN_KEY = 0;

// A client id travels as ASCII; a byte above 0x7f is refused, never folded
// onto an ASCII character.
const clientIdText = (bytes: Uint8Array): string => {
  try {
    return asciiText(bytes);
  } catch {
    throw new InvalidClientId(`${INVALID_REQUEST}: client_id is not ASCII`);
  }
};

const linkBytes = (encoded: string): Uint8Array => {
  try {
    return fromBase64Url(encoded);
  } catch {
    throw new Error(`${INVALID_REQUEST}: the link is not base64url`);
  }
};

const assertPayee = (kind: number, payee: Bytes32): PayeeKind => {
  if (kind !== ANY_COIN_KEY && kind !== 2 && kind !== 3) throw new Error(`invalid_request: payee kind ${kind} is not any coin key (0), a coin key (2) or a contract (3)`);
  const isZero = payee.every((byte) => byte === 0);
  if ((kind === ANY_COIN_KEY) !== isZero) throw new Error('invalid_request: a payee is named exactly when the payee kind pins one');
  return kind;
};

// The zero address is how the contract encodes no caller, so it never names one.
const assertCaller = (caller: Bytes32): Bytes32 => {
  if (bytes32(caller, 'caller').every((byte) => byte === 0)) throw new Error('invalid_request: the zero address names no caller');
  return caller;
};

export const encodeGrantRequest = (request: GrantRequest): Uint8Array => {
  const clientId = ascii(assertNormalisedClientId(request.clientId));
  if (clientId.length > MAX_CLIENT_ID_BYTES) throw new Error('invalid_request: client_id is too long for a request');
  if (!Number.isInteger(request.slot) || request.slot < 0 || request.slot > 0xff) throw new Error(`invalid_request: slot ${request.slot} is not a byte`);
  const key = request.granteeKey;
  return concat(
    Uint8Array.of(request.caller === undefined ? REQUEST_VERSION : REQUEST_VERSION_WITH_CALLER),
    fromHex(request.account, 32),
    Uint8Array.of(request.slot, ARM_CODE[key.arm], key.arm === 'k1' ? key.envelope : 0),
    ...pointCoordinates(key.pk),
    bytes32(request.readPk, 'read_pk'),
    Uint8Array.of(assertPayee(request.payToKind, request.payTo)),
    bytes32(request.payTo, 'payee'),
    request.caller === undefined ? new Uint8Array(0) : assertCaller(request.caller),
    Uint8Array.of(clientId.length),
    clientId,
  );
};

export const decodeGrantRequest = (bytes: Uint8Array): GrantRequest => {
  let at = 0;
  const take = (length: number): Uint8Array => {
    if (at + length > bytes.length) throw new Error('invalid_request: the request is cut short');
    return bytes.slice(at, (at += length));
  };
  const byte = (): number => take(1)[0] ?? 0;
  const version = byte();
  if (version !== REQUEST_VERSION && version !== REQUEST_VERSION_WITH_CALLER) throw new Error('invalid_request: unknown request version');
  const account = hexOf(take(32));
  const slot = byte();
  const armCode = byte();
  const envelope = byte();
  const pk: Point = { x: littleEndian(take(COORDINATE_BYTES)), y: littleEndian(take(COORDINATE_BYTES)) };
  const readPk = take(32);
  const kind = byte();
  const payTo = take(32);
  const payToKind = assertPayee(kind, payTo);
  const caller = version === REQUEST_VERSION_WITH_CALLER ? assertCaller(take(32)) : undefined;
  const clientId = assertNormalisedClientId(clientIdText(take(byte())));
  if (at !== bytes.length) throw new Error('invalid_request: trailing bytes after the request');
  let granteeKey: GrantKey;
  if (armCode === ARM_CODE.v1 && envelope === 0) granteeKey = { arm: 'v1', pk };
  else if (armCode === ARM_CODE.v1) throw new Error('invalid_request: a v1 grantee has no envelope');
  else if (armCode === ARM_CODE.k1) granteeKey = { arm: 'k1', pk, envelope: assertEnvelope(envelope) };
  else throw new Error('invalid_request: unknown grantee arm');
  return { account, clientId, slot, granteeKey, readPk, payTo, payToKind, ...(caller === undefined ? {} : { caller }) };
};

export const grantRequestLink = (request: GrantRequest): string =>
  GRANT_REQUEST_LINK_PREFIX + base64UrlOf(encodeGrantRequest(request));

export const grantRequestFromLink = (link: string): GrantRequest => {
  const body = linkBody(link, [GRANT_REQUEST_LINK_PREFIX, EARLIER_GRANT_REQUEST_LINK_PREFIX]);
  if (body === undefined) throw new Error('invalid_request: not a grant request link');
  return decodeGrantRequest(linkBytes(body));
};

// ── JSON forms ──────────────────────────────────────────────────────────────

type PointJson = { readonly x: string; readonly y: string };
const pointToJson = (point: Point): PointJson => ({ x: point.x.toString(), y: point.y.toString() });
const pointFromJson = (json: PointJson): Point => ({ x: BigInt(json.x), y: BigInt(json.y) });

type GrantKeyJson = { readonly arm: Arm; readonly pk: PointJson; readonly envelope?: number };
export type GrantRequestJson = {
  readonly account: string;
  readonly clientId: string;
  readonly slot: number;
  readonly granteeKey: GrantKeyJson;
  readonly readPk: string;
  readonly payTo: string;
  readonly payToKind?: PayeeKind;
  readonly caller?: string;
};

const grantKeyToJson = (key: GrantKey): GrantKeyJson =>
  key.arm === 'k1' ? { arm: 'k1', pk: pointToJson(key.pk), envelope: key.envelope } : { arm: 'v1', pk: pointToJson(key.pk) };

const grantKeyFromJson = (json: GrantKeyJson): GrantKey =>
  json.arm === 'k1' ? { arm: 'k1', pk: pointFromJson(json.pk), envelope: assertEnvelope(json.envelope ?? 0) } : { arm: 'v1', pk: pointFromJson(json.pk) };

export const grantRequestToJson = ({ caller, ...request }: GrantRequest): GrantRequestJson => ({
  ...request,
  granteeKey: grantKeyToJson(request.granteeKey),
  readPk: hexOf(request.readPk),
  payTo: hexOf(request.payTo),
  ...(caller === undefined ? {} : { caller: hexOf(caller) }),
});

export const grantRequestFromJson = (json: GrantRequestJson): GrantRequest => ({
  account: json.account,
  clientId: assertNormalisedClientId(json.clientId),
  slot: json.slot,
  granteeKey: grantKeyFromJson(json.granteeKey),
  readPk: fromHex(json.readPk, 32),
  payTo: fromHex(json.payTo, 32),
  payToKind: assertPayee(json.payToKind ?? 2, fromHex(json.payTo, 32)),
  ...(json.caller === undefined ? {} : { caller: assertCaller(fromHex(json.caller, 32)) }),
});

export type ScopeJson = {
  readonly salt: string;
  readonly withdrawUnshielded: boolean;
  readonly withdrawShielded: boolean;
  readonly withdrawShieldedToContract: boolean;
  readonly read: boolean;
  readonly object: { readonly color: string; readonly recipientKind: number; readonly recipient: string; readonly maxCoinValue: string };
  readonly perCallCap: string;
  readonly cap: string;
  readonly expiresAt: string;
  readonly rpIdHash: string;
  readonly readPkHash: string;
  readonly windowLen: string;
  readonly windowCap: string;
  // The pinned calling contract; absent for a grant any caller may spend through.
  readonly caller?: string;
};

export const scopeToJson = (scope: GrantScope): ScopeJson => ({
  salt: hexOf(scope.salt),
  withdrawUnshielded: scope.withdrawUnshielded,
  withdrawShielded: scope.withdrawShielded,
  withdrawShieldedToContract: scope.withdrawShieldedToContract,
  read: scope.read,
  object: {
    color: hexOf(scope.object.color),
    recipientKind: scope.object.recipientKind,
    recipient: hexOf(scope.object.recipient),
    maxCoinValue: scope.object.maxCoinValue.toString(),
  },
  perCallCap: scope.perCallCap.toString(),
  cap: scope.cap.toString(),
  expiresAt: scope.expiresAt.toString(),
  rpIdHash: hexOf(scope.rpIdHash),
  readPkHash: hexOf(scope.readPkHash),
  windowLen: scope.windowLen.toString(),
  windowCap: scope.windowCap.toString(),
  ...(scope.caller === undefined ? {} : { caller: hexOf(scope.caller) }),
});

export const scopeFromJson = (json: ScopeJson): GrantScope => ({
  salt: fromHex(json.salt, 32),
  withdrawUnshielded: json.withdrawUnshielded,
  withdrawShielded: json.withdrawShielded,
  withdrawShieldedToContract: json.withdrawShieldedToContract,
  read: json.read,
  object: {
    color: fromHex(json.object.color, 32),
    recipientKind: assertRecipientKind(json.object.recipientKind),
    recipient: fromHex(json.object.recipient, 32),
    maxCoinValue: BigInt(json.object.maxCoinValue),
  },
  perCallCap: BigInt(json.perCallCap),
  cap: BigInt(json.cap),
  expiresAt: BigInt(json.expiresAt),
  rpIdHash: fromHex(json.rpIdHash, 32),
  readPkHash: fromHex(json.readPkHash, 32),
  windowLen: BigInt(json.windowLen),
  windowCap: BigInt(json.windowCap),
  ...(json.caller === undefined ? {} : { caller: fromHex(json.caller, 32) }),
});

// ── The response ────────────────────────────────────────────────────────────

// The owner's response off chain, the fallback when it can't write the grant
// mailbox: the very message the mailbox would carry, sealed to the grantee's
// read key (mailbox.ts), with the grant it is for. Nothing in it is in clear,
// so a QR code or link showing it reveals nothing of the scope, and the
// grantee verifies it exactly as a mailbox message.
//
// Its compact form is grant_id (32) || the message's parts (192 each); the
// link is `midnight-account:grant-response?r=` and the form, base64url.
export type SealedResponse = { readonly grantId: Bytes32; readonly parts: readonly Uint8Array[] };

export const GRANT_RESPONSE_LINK_PREFIX = 'midnight-account:grant-response?r=';

const EARLIER_GRANT_RESPONSE_LINK_PREFIX = 'midnight-mandate:grant-response?r=';

const PART_BYTES = 192;

export const encodeSealedResponse = (response: SealedResponse): Uint8Array => concat(bytes32(response.grantId, 'grant_id'), ...response.parts);

export const decodeSealedResponse = (bytes: Uint8Array): SealedResponse => {
  const body = bytes.length - 32;
  if (body <= 0 || body % PART_BYTES !== 0) throw new Error('invalid_request: a sealed response is a grant id and whole inbox entries');
  const parts = Array.from({ length: body / PART_BYTES }, (_, index) => bytes.slice(32 + index * PART_BYTES, 32 + (index + 1) * PART_BYTES));
  return { grantId: bytes.slice(0, 32), parts };
};

export const sealedResponseLink = (response: SealedResponse): string =>
  GRANT_RESPONSE_LINK_PREFIX + base64UrlOf(encodeSealedResponse(response));

export const sealedResponseFromLink = (link: string): SealedResponse => {
  const body = linkBody(link, [GRANT_RESPONSE_LINK_PREFIX, EARLIER_GRANT_RESPONSE_LINK_PREFIX]);
  if (body === undefined) throw new Error('invalid_request: not a grant response link');
  return decodeSealedResponse(linkBytes(body));
};
