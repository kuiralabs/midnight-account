# midnight-account

An account contract for Midnight, with its client library and its ledger-9 SDK. An owner holds funds in the account, authorises calls from one or more devices, and can grant an agent a scoped spending allowance that the contract enforces on every call and any device can revoke.

It is an independent implementation of these Midnight Improvement Proposals, written from their text and never from the code of Midnight Passport, their reference implementation:
- [MIP-0012](https://github.com/midnightntwrk/midnight-improvement-proposals/blob/main/mips/mip-0012-native-asset-custody.md), native asset custody, and [MIP-0013](https://github.com/midnightntwrk/midnight-improvement-proposals/blob/main/mips/mip-0013-account-authorisation.md), account authorisation, as merged upstream at midnight-improvement-proposals commit `078a5a7`
- [MIP-0030](https://github.com/midnightntwrk/midnight-improvement-proposals/blob/main/mips/mip-0030-ecdsa-account-authorisation.md), ECDSA authorisation: its k1 (secp256k1) device and boot recipes, written from the signature-schemes draft at Passport commit `55aa287`
- [MIP-0033](https://github.com/midnightntwrk/midnight-improvement-proposals/blob/main/mips/mip-0033-scoped-grants.md), scoped grants, written from the scoped-grants draft with its caller revision (`spec_version = 3`) at Passport commit `cd34638`

All four are Proposed. This implementation is experimental and has not been audited. It has run on a local ledger-9 network and on stagenet, not on Preview, Preprod or Mainnet. Its first application is `mn grant` in [midnight-cli](https://github.com/kuiralabs/midnight-cli).

## Where it stands

**The contract** (`account/contract/Account.compact`, Compact toolchain 0.36.0) exports 32 circuits:
- 20 account circuits: the two permissionless deposits, activation of a dormant account by its committed key on each device arm (JubJub and k1), and, behind the device seam on each arm, the three withdrawals, adding and removing a device, rotating the encryption key, appending to the inbox, and appending up to four inbox entries under one signature (`append_inbox_batch`, an addition of this implementation)
- 6 grant lifecycle circuits: issue, revoke and revoke-all on each device arm
- 6 grant twins: the three withdrawals for each grantee arm, JubJub and k1

It also exports 40 pure circuits: the derivations and challenges the texts define. There is no P-256 arm and no recovery circuit yet.

**The library** (`account/src/`, `@kuiralabs/midnight-account`) needs no Midnight runtime:
- `crypto/`: bytes, curves, JubJub, wire forms, the v1 (Schnorr over JubJub) and k1 (ECDSA over secp256k1) signatures, X25519, and the sealing suite every sealed form shares
- `account/`: the MIP-0012 and MIP-0013 byte recipes (device entries, boot commitments, challenges) and the inbox entry that lets the account's key holder find every coin from chain data
- `grants/`: MIP-0033's recipes, the k1 envelope, grantee key validation, `client_id` normalisation, issuance, the GrantViewSeal, the grant and owner-device mailboxes, device codes, and grant requests and responses as links
- `x402/`: an agent's authorisation of an x402 payment made from its grant

**The SDK** (`chain/`, `@kuiralabs/midnight-account-chain`) deploys and runs the account on a ledger-9 network for an owner and an agent. See `chain/README.md`.

**Evidence:**
- Passport's 36 published vectors for the caller revision agree three ways, on both grantee arms: Passport's compiled contract, this library's recipes, and this contract's compiled circuits.
- Passport's 3 pinned signatures verify. The k1 ones verify in the low-S form given and in the high-S form, and not for a key issued under the other envelope. The v1 one is rebuilt from its challenge's arguments, with its grind nonce found again.
- Every device call in the contract tests is signed from the library's recipes and executed by the compiled contract in process, on compact-runtime 0.21.0 (`account/test/account/runner.ts`).

## Running

Node 22.18 or later, and the Compact toolchain 0.36.0 (`compact update 0.36.0`).

The repository is two npm workspaces, `account/` and `chain/`, installed together from the root with one lockfile:

```
npm install                 # also builds the library into account/dist/
npm run compile -w chain    # the contract with its proving keys, into chain/managed/ (about 4.5 GB)
npm run compile:stagenet -w chain  # the stagenet build the chain package also ships (Compact 0.33.0-rc.2)
npm test                    # both packages; the library compiles its own copy of the contract without proving keys first
npm run typecheck
npm run build               # both packages as JavaScript, in their dist/
```

The library's tests and typecheck need only `npm install`; the chain package's need the two compiles above.

## Packages

- **`@kuiralabs/midnight-account`** (`account/`): the library. Its runtime dependencies are `@noble/ciphers`, `@noble/curves` and `@noble/hashes`, each pinned exactly.
- **`@kuiralabs/midnight-account-chain`** (`chain/`): the SDK. It exports twelve entry points (`addresses`, `agent`, `artefacts`, `browser`, `connector`, `context`, `contract`, `deposit`, `errors`, `owner`, `reader`, `testing`) and holds no ambient state: the application gives it a context (its network, where the proving keys come from, a clock, a progress listener) and its ports (a fee wallet, the owner's device or the agent's key, stores for their records, where private state lives and its password). `docs/sdk-surface.md` is its design. It carries the compiled contract's JavaScript and compactc's manifest, but not the proving keys: it fetches each key file when midnight-js first asks for it, from the build's release in [kuiralabs/midnight-account-artifacts](https://github.com/kuiralabs/midnight-account-artifacts) or a source the application names, and keeps it only if it matches the manifest. Midnight's SDK packages are its peer dependencies, so an application loads one copy of each.

The chain package depends on the library by version, which the workspaces link to `account/`, and imports it from `account/dist/`. After changing `account/src/`, run `npm run build -w account`; the chain package's typecheck does it itself.

`account/contract/Account.compact` carries each gated circuit's domain tag precomputed. `node account/scripts/domainTags.ts --write` regenerates that block from the recipes, and a test fails if the two drift.

## License

Apache-2.0. See `LICENSE`.
