# Fixtures

`passport-grants-v3.json` is Midnight Passport's published cross-implementation vector set for the scoped-grants draft's caller revision (`spec_version = 3`, `caller_commit`, the `scope:v2` digest), copied unchanged from [midnightntwrk/passport](https://github.com/midnightntwrk/passport) at commit `cd346383c89b9ac3b328122b0053d66a2ce6215e`, path `contract/src/tests/vectors/grants-v3.json`. It holds 36 vectors. It replaced the e1 set (commit `55aa2876edadc5aa873b6693d563d04342e99a88`, `grants-e1.json`), with which 28 of them are the same.

SHA-256 of the file as copied: `5703d72e3e0937d0d72398251fa23e40c1e66195dc17088d5d66d4a3c9344bc7`.

The recipes in `src/grants/` are written from the text of the draft at that commit and of MIP-0013 and MIP-0030 (k1 device and boot v2), not from Passport's code; these vectors are what they are checked against.
