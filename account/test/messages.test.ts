// The grant request's compact form and link round-trip on both grantee arms,
// stay small enough for a QR code, and refuse anything malformed; the JSON
// forms round-trip too.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  GRANT_REQUEST_LINK_PREFIX,
  GRANT_RESPONSE_LINK_PREFIX,
  type GrantRequest,
  decodeGrantRequest,
  encodeGrantRequest,
  grantRequestFromJson,
  grantRequestFromLink,
  grantRequestLink,
  grantRequestToJson,
  sealMailbox,
  sealedResponseFromLink,
  sealedResponseLink,
  hexOf,
  k1PublicKey,
  k1SecretKey,
  v1PublicKey,
  v1SecretKey,
  x25519KeyPair,
} from '../src/index.ts';

const fresh = (): Uint8Array => new Uint8Array(randomBytes(32));

const v1Request = (): GrantRequest => ({
  account: hexOf(fresh()),
  clientId: 'mais:bench-agent',
  slot: 7,
  granteeKey: { arm: 'v1', pk: v1PublicKey(v1SecretKey()) },
  readPk: x25519KeyPair().public,
  payTo: fresh(),
  payToKind: 2,
});

const k1Request = (): GrantRequest => ({ ...v1Request(), granteeKey: { arm: 'k1', pk: k1PublicKey(k1SecretKey()), envelope: 0 }, payToKind: 3 });

describe('the grant request', () => {
  it('round-trips through its link on both grantee arms', () => {
    for (const request of [v1Request(), k1Request()]) assert.deepEqual(grantRequestFromLink(grantRequestLink(request)), request);
  });

  it('is small enough for a QR code: under 300 characters as a link with a 16-byte client_id', () => {
    assert.ok(grantRequestLink(v1Request()).length < 300);
  });

  it('can ask to pay any coin key, with no payee named', () => {
    const anyPayee: GrantRequest = { ...v1Request(), payToKind: 0, payTo: new Uint8Array(32) };
    assert.deepEqual(grantRequestFromLink(grantRequestLink(anyPayee)), anyPayee);
    assert.throws(() => encodeGrantRequest({ ...anyPayee, payTo: fresh() }), /payee is named exactly when/);
    assert.throws(() => encodeGrantRequest({ ...v1Request(), payTo: new Uint8Array(32) }), /payee is named exactly when/);
  });

  it('round-trips through its JSON form, with and without a caller', () => {
    for (const request of [k1Request(), { ...k1Request(), caller: fresh() }]) assert.deepEqual(grantRequestFromJson(grantRequestToJson(request)), request);
  });

  it('can name the contract that must call the account, as version 2; without one it is version 1, as before', () => {
    const pinned: GrantRequest = { ...k1Request(), caller: fresh() };
    const encoded = encodeGrantRequest(pinned);
    assert.equal(encoded[0], 2);
    assert.equal(encoded.length, encodeGrantRequest(k1Request()).length + 32);
    assert.deepEqual(grantRequestFromLink(grantRequestLink(pinned)), pinned);
    assert.equal(encodeGrantRequest(k1Request())[0], 1);
    assert.ok(grantRequestLink(pinned).length < 350);
  });

  it('refuses the zero address as a caller: the contract reads it as none', () => {
    assert.throws(() => encodeGrantRequest({ ...k1Request(), caller: new Uint8Array(32) }), /zero address names no caller/);
    const zeroCaller = encodeGrantRequest({ ...k1Request(), caller: fresh() });
    zeroCaller.fill(0, 165, 197);
    assert.throws(() => decodeGrantRequest(zeroCaller), /zero address names no caller/);
  });

  it('refuses another link, another version, a cut or padded form, and bad fields', () => {
    const encoded = encodeGrantRequest(v1Request());
    assert.throws(() => grantRequestFromLink('https://example.com/?r=AA'), /not a grant request link/);
    const otherVersion = encoded.slice();
    otherVersion[0] = 3;
    assert.throws(() => decodeGrantRequest(otherVersion), /unknown request version/);
    assert.throws(() => decodeGrantRequest(encoded.subarray(0, encoded.length - 1)), /cut short/);
    assert.throws(() => decodeGrantRequest(Uint8Array.of(...encoded, 0)), /trailing bytes/);
    const v1WithEnvelope = encoded.slice();
    v1WithEnvelope[35] = 1;
    assert.throws(() => decodeGrantRequest(v1WithEnvelope), /v1 grantee has no envelope/);
    const unknownArm = encoded.slice();
    unknownArm[34] = 9;
    assert.throws(() => decodeGrantRequest(unknownArm), /unknown grantee arm/);
    const badKind = encoded.slice();
    badKind[132] = 1;
    assert.throws(() => decodeGrantRequest(badKind), /payee kind/);
    assert.throws(() => encodeGrantRequest({ ...v1Request(), clientId: 'Not Normalised' }), /client_id/);
    assert.throws(() => encodeGrantRequest({ ...v1Request(), slot: 256 }), /slot/);
  });

  it('refuses a client_id byte above 0x7f, rather than folding it onto an ASCII one', () => {
    const encoded = encodeGrantRequest(v1Request());
    const folded = encoded.slice();
    folded[folded.length - 1] |= 0x80;
    assert.throws(() => decodeGrantRequest(folded), /client_id is not ASCII/);
  });

  it('refuses a link with a character outside base64url', () => {
    const link = grantRequestLink(v1Request());
    assert.throws(() => grantRequestFromLink(`${link.slice(0, -1)}!`), /not base64url/);
  });

  it('names its link scheme once', () => {
    assert.ok(grantRequestLink(v1Request()).startsWith(GRANT_REQUEST_LINK_PREFIX));
  });

  it('writes the midnight-account scheme', () => {
    assert.equal(GRANT_REQUEST_LINK_PREFIX, 'midnight-account:grant-request?r=');
  });

  it('still reads a link written with the earlier midnight-mandate scheme', () => {
    const request = v1Request();
    const earlier = grantRequestLink(request).replace(GRANT_REQUEST_LINK_PREFIX, 'midnight-mandate:grant-request?r=');
    assert.deepEqual(grantRequestFromLink(earlier), grantRequestFromLink(grantRequestLink(request)));
  });
});

describe('the sealed response', () => {
  it('round-trips through its link, carrying only the grant id and sealed parts', () => {
    const grantId = fresh();
    const parts = sealMailbox(x25519KeyPair().public, grantId, fresh(), {
      salt: fresh(),
      object: { color: new Uint8Array(32), recipientKind: 2, recipient: fresh(), maxCoinValue: 2_000_000n },
      rpIdHash: new Uint8Array(32),
      encSecret: fresh(),
    });
    assert.deepEqual(sealedResponseFromLink(sealedResponseLink({ grantId, parts })), { grantId, parts });
  });

  it('refuses another link and a form that is not whole inbox entries', () => {
    assert.throws(() => sealedResponseFromLink(grantRequestLink(v1Request())), /not a grant response link/);
    assert.throws(() => sealedResponseFromLink(GRANT_RESPONSE_LINK_PREFIX + Buffer.from(new Uint8Array(33)).toString('base64url')), /whole inbox entries/);
  });

  it('writes the midnight-account scheme, and still reads the earlier midnight-mandate one', () => {
    assert.equal(GRANT_RESPONSE_LINK_PREFIX, 'midnight-account:grant-response?r=');
    const response = { grantId: fresh(), parts: [new Uint8Array(192).fill(7)] };
    const earlier = sealedResponseLink(response).replace(GRANT_RESPONSE_LINK_PREFIX, 'midnight-mandate:grant-response?r=');
    assert.deepEqual(sealedResponseFromLink(earlier), response);
  });
});
