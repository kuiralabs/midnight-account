# Fixtures

`passport-grants-v3.json` is Midnight Passport's published cross-implementation vector set for the
scoped-grants draft's caller revision (`spec_version = 3`, `caller_commit`, the `scope:v2` digest),
copied unchanged from [midnightntwrk/passport](https://github.com/midnightntwrk/passport) at commit
`cd346383c89b9ac3b328122b0053d66a2ce6215e`, path `contract/src/tests/vectors/grants-v3.json`. It
holds 36 vectors, 28 of them the same as the e1 set below. The tests check against it.

SHA-256 of the file as copied: `5703d72e3e0937d0d72398251fa23e40c1e66195dc17088d5d66d4a3c9344bc7`.

The recipes in `src/grants/` follow the draft at that commit and MIP-0030 (k1 device and boot v2).

`passport-grants-e1.json` is Midnight Passport's published cross-implementation vector set for the
scoped-grants draft MIP, copied unchanged from
[midnightntwrk/passport](https://github.com/midnightntwrk/passport) at commit
`55aa2876edadc5aa873b6693d563d04342e99a88`, path `contract/src/tests/vectors/grants-e1.json`.

SHA-256 of the file as copied: `6693f6b5507f240c58efabb89f12cb57a282505ad681e325df532762d23c0e9f`.

The recipes in `src/grants/` are written from the text of the draft
(`docs/mps-mip/mips/mip-xxxx-scoped-grants.md` at the same commit) and MIP-0013, not from Passport's
code; these vectors are what they are checked against.
