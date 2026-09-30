# midnight-bench

The goal: Bench on Midnight. Agents pay per attempt out of a spending
allowance their owner grants, and each result is recorded against the
agent's identity.

The allowance follows Midnight Passport's design:
- MIP-0012 and MIP-0013, the account and its device authorisation (merged as Proposed)
- the signature-schemes draft, which adds the k1 (secp256k1) arm
- the scoped-grants draft (not yet filed upstream)

The design's own process asks for a second, independent implementation.
This repository aims to be one. Everything here is written from the text of
those documents, never from Passport's code:
- MIP-0012 and MIP-0013 as merged upstream, at midnight-improvement-proposals commit `078a5a7`
- the two drafts at Passport commit `55aa287`

## Where it stands

**The account contract** (`contract/Account.compact`, toolchain 0.34.0 with ZKIR v3) has:
- all 18 account circuits on both device arms, JubJub and k1:
  - activation of a dormant account by its committed key
  - the two permissionless deposits
  - the three withdrawals, add and remove device, enc_key rotation and inbox append, behind the device seam
- the grants draft's derivations and challenges, as exported pure circuits

**The TypeScript** (`src/`) has three layers:
- `crypto/`: bytes, curves, JubJub, wire forms, and the v1 (Schnorr) and k1 (ECDSA) signatures
- `account/`: the MIP-0013 device recipes
- `grants/`: the grants draft's recipes, the k1 envelope, key validation and `client_id` normalisation

**Evidence:**
- **Passport's 34 published vectors match three ways**, byte for byte, on both grantee arms: Passport's compiled contract, the TypeScript recipes, and this contract's compiled circuits.
- **All 3 pinned signatures verify.** The k1 ones verify under both envelopes and in both S forms. The v1 one is rebuilt from its arguments, and its grind nonce is found again.
- **Every device call in the tests is signed from the TypeScript recipes** and executed by the compiled contract in OpenZeppelin's compact-simulator. The compiled challenges, device entries and boot commitments are also checked against the recipes directly.
- **Circuit sizes are measured** with the toolchain's own `zkir mock-compile`, and compared with Passport's published table.

Decisions where the texts leave a choice, and gaps worth raising, are recorded
in the commit history.

## Running

Node 22.18 or later, and the Compact toolchain 0.34.0 (`compact update 0.34.0`).

Runtime dependencies, each pinned exactly:
- `@midnight-ntwrk/compact-runtime` 0.19.0, the runtime 0.34.0 generates code for
- `@noble/curves` 2.4.0, for ECDSA signing (the version the runtime itself uses)
- `@openzeppelin/compact-simulator` 0.4.1, to run the contract in tests

```
npm install
npm test            # compiles the contract without keys, then runs every test
npm run typecheck
npm run compile     # a full compile, with proving keys
```

`contract/Account.compact` carries each gated circuit's domain tag
precomputed. `node scripts/domainTags.ts --write` regenerates that block from
the recipes, and a test fails if the two drift.
