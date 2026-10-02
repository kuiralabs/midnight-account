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

**The account contract** (`contract/Account.compact`, toolchain 0.34.0 with ZKIR v3, and 0.35.0 for the chain build) has all 30 circuits:
- the 18 account circuits on both device arms, JubJub and k1:
  - activation of a dormant account by its committed key
  - the two permissionless deposits
  - the three withdrawals, add and remove device, enc_key rotation and inbox append, behind the device seam
- the grant lifecycle (issue, revoke, revoke-all) on both device arms
- the six grant twins: the three withdrawals on both grantee arms
- the grants draft's derivations and challenges, as exported pure circuits

**The TypeScript** (`src/`) has three layers:
- `crypto/`: bytes, curves, JubJub, wire forms, and the v1 (Schnorr) and k1 (ECDSA) signatures
- `account/`: the MIP-0013 device recipes
- `grants/`: the grants draft's recipes, the k1 envelope, key validation and `client_id` normalisation, the GrantViewSeal, the grant mailbox, and grant requests as links

**On chain** (`chain/`, ledger 9 on a local network): everything above, run
end to end by an owner and an agent. See `chain/README.md`.

**Findings** for Passport, midnight-js, Compact and the node are drafted in
`docs/findings/`. The plan for the agent connector, `midnight-mandate`, is
`docs/agent-cli-proposal.md`.

**Evidence:**
- **Passport's 34 published vectors match three ways**, byte for byte, on both grantee arms: Passport's compiled contract, the TypeScript recipes, and this contract's compiled circuits.
- **All 3 pinned signatures verify.** The k1 ones verify under both envelopes and in both S forms. The v1 one is rebuilt from its arguments, and its grind nonce is found again.
- **Every device call in the tests is signed from the TypeScript recipes** and executed by the compiled contract in OpenZeppelin's compact-simulator. The compiled challenges, device entries and boot commitments are also checked against the recipes directly.
- **Circuit sizes are measured** with the toolchain's own `zkir mock-compile`, and compared with Passport's published table.

Decisions where the texts leave a choice, and gaps worth raising, are recorded
in the commit history.

## Running

Node 22.18 or later, and the Compact toolchain 0.34.0 (`compact update 0.34.0`).

Dependencies, each pinned exactly:
- `@noble/curves` 2.4.0, for ECDSA signing (the version the runtime itself
  uses): the library's one runtime dependency
- `@midnight-ntwrk/compact-runtime` 0.19.0, the runtime 0.34.0 generates code
  for, and `@openzeppelin/compact-simulator` 0.4.1, to run the contract in
  tests: both development dependencies

```
npm install         # also builds the library into dist/
npm test            # compiles the contract without keys, then runs every test
npm run typecheck
npm run compile     # a full compile, with proving keys
npm run build       # the library as JavaScript, in dist/
```

## Packages

Two packages, built to JavaScript and kept `private` until they are
published:
- **`@kuiralabs/midnight-account`** (this directory): the runtime-free
  library in `src/`.
- **`@kuiralabs/midnight-account-chain`** (`chain/`): the ledger-9 code a
  client builds on: the reader, the connection, composition, devices and
  grantees. It carries the compiled contract's JavaScript and compactc's
  manifest, but not the proving keys: a client fetches them, checks them
  against that manifest, and passes their directory in (`ProviderPaths`).
  The owner session, the roster, the bench's agent and the profiles keep
  their records in `chain/.state/`, so they stay tools of this repository
  and are not built. Every module is wired to the local network
  (`src/localnet.ts`) for now: other networks come later.

Both are linked with `file:` dependencies, and both run built output:
- **`chain/`** imports the library from its `dist/`. After changing
  `src/`, run `npm run build` here; `chain/`'s typecheck does it itself. A
  build overwrites `dist/` in place, so whatever runs from it meanwhile
  keeps working; `npm run clean` empties it.
- **`midnight-mandate`** rebuilds both before its tests, its typecheck and
  its e2e.
- **Publishing** replaces `chain/`'s `file:..` link to the library with a
  version range.

`contract/Account.compact` carries each gated circuit's domain tag
precomputed. `node scripts/domainTags.ts --write` regenerates that block from
the recipes, and a test fails if the two drift.
