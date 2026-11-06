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
- MIP-0030's k1 device and boot recipes (v2, binding the key's envelope)
- the signature-schemes draft at Passport commit `55aa287`, and the scoped-grants draft with its caller revision at `cd34638`

## Where it stands

**The account contract** (`account/contract/Account.compact`, toolchain 0.36.0, which generates ZKIR v3 only, for the library's tests and the chain build alike) has all 30 circuits:
- the 18 account circuits on both device arms, JubJub and k1:
  - activation of a dormant account by its committed key
  - the two permissionless deposits
  - the three withdrawals, add and remove device, enc_key rotation and inbox append, behind the device seam
- the grant lifecycle (issue, revoke, revoke-all) on both device arms
- the six grant twins: the three withdrawals on both grantee arms
- the grants draft's derivations and challenges, as exported pure circuits

**The TypeScript** (`account/src/`) has three layers:
- `crypto/`: bytes, curves, JubJub, wire forms, and the v1 (Schnorr) and k1 (ECDSA) signatures
- `account/`: the MIP-0013 device recipes
- `grants/`: the grants draft's recipes, the k1 envelope, key validation and `client_id` normalisation, the GrantViewSeal, the grant mailbox, and grant requests as links

**On chain** (`chain/`, ledger 9 on a local network): everything above, run
end to end by an owner and an agent. See `chain/README.md`.

**Findings** for Passport, midnight-js, Compact and the node are drafted in
midnight-bench's `docs/findings/`. The plan for the agent connector, `midnight-mandate`, its
decisions and its progress are in `kuiralabs/midnight-agents-internal`
(`plan/PHASE_2.md`, `DECISIONS.md` and `STATUS.md`).

**Evidence:**
- **Passport's 34 published vectors match three ways**, byte for byte, on both grantee arms: Passport's compiled contract, the TypeScript recipes, and this contract's compiled circuits.
- **All 3 pinned signatures verify.** The k1 ones verify under both envelopes and in both S forms. The v1 one is rebuilt from its arguments, and its grind nonce is found again.
- **Every device call in the tests is signed from the TypeScript recipes** and executed by the compiled contract in OpenZeppelin's compact-simulator. The compiled challenges, device entries and boot commitments are also checked against the recipes directly.
- **Circuit sizes are measured** with the toolchain's own `zkir mock-compile`, and compared with Passport's published table.

Decisions where the texts leave a choice, and gaps worth raising, are recorded
in the commit history.

## Running

Node 22.18 or later, and the Compact toolchain 0.36.0 (`compact update 0.36.0`).

Dependencies, each pinned exactly:
- `@noble/curves` 2.4.0, for ECDSA signing (the version the runtime itself
  uses): the library's one runtime dependency
- `@midnight-ntwrk/compact-runtime` 0.21.0, the runtime 0.36.0 generates code
  for, which the tests run the contract on directly (`account/test/account/runner.ts`):
  a development dependency

The repository is two npm workspaces, `account/` and `chain/`, installed together from the root with one lockfile:

```
npm install                 # also builds the library into account/dist/
npm test                    # both packages: the library compiles the contract without keys first
npm run typecheck
npm run build               # both packages as JavaScript, in their dist/
npm run compile -w account  # a full compile of the library's contract, with proving keys
```

## Packages

Two packages, built to JavaScript:
- **`@kuiralabs/midnight-account`** (`account/`): the runtime-free library in `account/src/`.
- **`@kuiralabs/midnight-account-chain`** (`chain/`): the SDK on ledger 9. It exports eleven entry points (`context`, `reader`, `owner`, `agent`, `deposit`, `artefacts`, `connector`, `addresses`, `errors`, `testing`, `contract`; `chain/src/entry/`) and nothing else. It holds no ambient state: the application gives it a context (its network, where the proving keys come from, a clock, a progress listener) and its ports (a fee wallet, the owner's device or the agent's key, the stores for their records, where private state lives and its password). `docs/sdk-surface.md` is the design. It carries the compiled contract's JavaScript and compactc's manifest, but not the proving keys (4 GB in all): its artefact cache fetches each file as midnight-js first asks for it, from the build's release in [kuiralabs/midnight-account-artifacts](https://github.com/kuiralabs/midnight-account-artifacts) or a source the application names, and keeps it only if it matches that manifest.

The application side that once lived here (the local network's preset, the profile and seed wallets, the scripts, the owner's command line and the driver) is midnight-bench's now ([kuiralabs/midnight-bench](https://github.com/kuiralabs/midnight-bench)), an application of the SDK. testkit-js is a development dependency: only the SDK's tests load it, so a client of the package never installs it.

**One copy of Midnight's on-chain runtime.** An application must load one copy of `@midnightntwrk/onchain-runtime-v4`: two copies break every agent payment ("expected instance of StateValue"). midnight-js-protocol pins it exactly and compact-runtime asks only for a range, so the chain package declares it at exactly midnight-js-protocol's version, and a fresh install gets one copy. A project whose lockfile already placed a newer copy for compact-runtime keeps two until `npm dedupe` moves them to one; `npm ls @midnightntwrk/onchain-runtime-v4` shows which it has.

Chain depends on the library by its version, which the workspaces link to `account/` in this repository, so the published package names the same version the repository builds against. Both run built output:
- **`chain/`** imports the library from `account/dist/`. After changing `account/src/`, run `npm run build -w account`; `chain/`'s typecheck does it itself. A build overwrites `dist/` in place, so whatever runs from it meanwhile keeps working; `npm run clean` empties it.
- **`midnight-mandate`** rebuilds both before its tests, its typecheck and its e2e.

`account/contract/Account.compact` carries each gated circuit's domain tag precomputed. `node account/scripts/domainTags.ts --write` regenerates that block from the recipes, and a test fails if the two drift.
