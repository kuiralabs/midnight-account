// Passport's published scoped-grant vectors, checked against recipes written
// from the text of the draft MIP and MIP-0013 (src/grants/). A vector that does
// not match is a place where the text and Passport's compiled code disagree.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  JUBJUB_ORDER,
  envelopeDigest,
  hexOf,
  jubjubAdd,
  JUBJUB_GENERATOR,
  jubjubMul,
  ascii,
  grindNonceFor,
  jubjubSignatureFromWire,
  k1SignatureFromWire,
  littleEndian,
  originHash,
  pointFromWire,
  sha256,
  verifyK1Grant,
  verifyV1,
} from '../src/index.ts';
import { dstTagFor, fixtureKeyHex, jubjubSignatureCase, k1SignatureCase, preimageFor, type Vector } from './vectorCases.ts';
import passport from './fixtures/passport-grants-v3.json' with { type: 'json' };

const vectors: readonly Vector[] = passport.vectors;

describe("Passport's scoped-grant vectors", () => {
  it('has the 36 vectors of the caller revision (scope:v2)', () => {
    assert.equal(vectors.length, 36);
  });

  describe('fixtures derive as the text says', () => {
    it('origin_hash of the browser origin', () => {
      assert.equal(hexOf(originHash(passport.fixtures.origin)), passport.fixtures.origin_hash);
    });

    it('rp_id_hash is SHA-256 of the host', () => {
      assert.equal(hexOf(sha256(ascii('bank.example'))), passport.fixtures.rp_id_hash);
    });
  });

  describe('every preimage and digest, from the recipe in the text', () => {
    for (const vector of vectors) {
      it(`${vector.name} (${vector.circuit}, section ${vector.section})`, () => {
        const preimage = preimageFor(vector);
        assert.equal(preimage.length, vector.preimage_len, 'preimage length');
        assert.equal(hexOf(preimage), vector.preimage, 'preimage bytes');
        assert.equal(hexOf(sha256(preimage)), vector.digest, 'digest');
      });
    }
  });

  describe("every domain tag is the one the text's naming rule gives", () => {
    for (const vector of vectors.filter((v) => 'dst_tag' in v.args)) {
      it(vector.circuit, () => {
        assert.equal(dstTagFor(vector), vector.args.dst_tag);
      });
    }
  });
});

describe("Passport's signature vectors", () => {
  const [envelope0, envelope1, jubjubRecord] = passport.signatures;
  const k1Pk = pointFromWire('k1', fixtureKeyHex('k1'));

  for (const signature of [envelope0, envelope1].map(k1SignatureCase)) {
    describe(`k1, envelope ${signature.envelope}`, () => {
      const key = { pk: k1Pk, envelope: signature.envelope };
      const lowS = k1SignatureFromWire(signature.sigLe);

      it('signs the envelope digest of the challenge', () => {
        assert.equal(hexOf(envelopeDigest(signature.envelope, signature.challenge)), signature.signedDigest);
      });

      it('verifies, in the low-S form given', () => {
        assert.equal(verifyK1Grant(key, signature.challenge, lowS), true);
      });

      it('verifies in the high-S form too, as the text requires', () => {
        assert.equal(verifyK1Grant(key, signature.challenge, { r: lowS.r, s: signature.sHigh }), true);
      });

      it('does not verify for a key issued under the other envelope', () => {
        assert.equal(verifyK1Grant({ ...key, envelope: signature.envelope === 0 ? 1 : 0 }, signature.challenge, lowS), false);
      });
    });
  }

  describe('v1 (JubJub Schnorr)', () => {
    const jubjub = jubjubSignatureCase(jubjubRecord);
    const c = littleEndian(jubjub.challenge);
    const signature = jubjubSignatureFromWire(jubjub.sigLe);

    it('signs the v1 unshielded grant challenge rebuilt from its own arguments', () => {
      assert.deepEqual(sha256(jubjub.challengeAt(jubjub.signer.grindNonce)), jubjub.challenge);
    });

    it('its grind_nonce is the first from 0 whose challenge is below the subgroup order', () => {
      assert.ok(c < JUBJUB_ORDER);
      assert.equal(grindNonceFor(jubjub.challengeAt), jubjub.signer.grindNonce);
    });

    it('the key is that of the pinned secret', () => {
      assert.deepEqual(jubjub.signer.pk, jubjubMul(JUBJUB_GENERATOR, jubjub.sk));
    });

    it('announcement and response are those of the pinned nonce scalar', () => {
      assert.deepEqual(signature.sigR, jubjubMul(JUBJUB_GENERATOR, jubjub.nonceScalar));
      assert.deepEqual(signature.sigR, jubjub.signer.sigR);
      assert.equal(signature.s, (jubjub.nonceScalar + c * jubjub.sk) % JUBJUB_ORDER);
    });

    it('verifies: s·G == R + c·pk', () => {
      assert.equal(verifyV1(jubjub.signer.pk, jubjub.challenge, signature), true);
    });

    it('does not verify for another key', () => {
      assert.equal(verifyV1(jubjubAdd(JUBJUB_GENERATOR, JUBJUB_GENERATOR), jubjub.challenge, signature), false);
    });

    it('does not verify over a challenge the signer did not grind', () => {
      assert.equal(verifyV1(jubjub.signer.pk, sha256(jubjub.challengeAt(0n)), signature), false);
    });
  });
});
