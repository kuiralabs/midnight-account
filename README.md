# midnight-bench

The goal: Bench on Midnight. Agents pay per attempt out of a spending
allowance their owner grants, and each result is recorded against the
agent's identity.

The allowance follows Midnight Passport's design. That design is:
- MIP-0012 and MIP-0013, the account and its device authorisation (merged as Proposed)
- the scoped-grants draft (not yet filed upstream)

The design's own process asks for a second, independent implementation.
This repository aims to be one.

## Where it stands

**Slice 1: the scoped-grant byte recipes, written from the specification text alone.**

`src/grants/` implements:
- the grant identity
- the origin hash
- the four scope commitments
- the six grant challenges and six lifecycle challenges
- the k1 envelope digest
- the k1 and v1 wire forms
- k1 ECDSA verification under the grant's envelope
- the v1 in-circuit Schnorr check, and grinding (MIP-0013 section 5)
- section 3.3 key validation
- section 4.4 `client_id` normalisation

They are written from these documents at Passport commit
`55aa2876edadc5aa873b6693d563d04342e99a88`:
- the scoped-grants draft (`docs/mps-mip/mips/mip-xxxx-scoped-grants.md`)
- MIP-0013
- the signature-schemes draft

None of it is taken from Passport's code.

The results are checked against Passport's published vector set (`test/fixtures/`):
- **34 of 34 preimages and digests match**, byte for byte, on both grantee arms (k1 and v1).
- All 12 domain tags follow the text's naming rule.
- **3 of 3 pinned signatures verify:**
  - k1 under envelope 0 and envelope 1, each in both the low-S and high-S forms
  - v1 JubJub Schnorr. Its challenge is rebuilt from its arguments, and 17 is confirmed as the first grinding nonce that lands below the subgroup order.
- One chain test goes from the origin string to a verified spend signature.
  - It uses only these recipes.
  - Passport's values appear only as expected results.

I found no place where the current text and the vectors disagree. Passport's
vector file records one earlier disagreement: the v1 key element of `grant_id`
was 32 bytes in the text and is 64 bytes in the compiled contract. The text
has since been corrected to the compiled form, and these recipes follow the
corrected text.

## Running

Node 22.18 or later. There are no runtime dependencies.

```
npm install
npm test
npm run typecheck
```
