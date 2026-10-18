# Handover: midnight-wallet-cli (`mn`) on ledger 9

**From:** the session that built midnight-bench and midnight-mandate
**To:** the session responsible for `mn` (midnight-wallet-cli) changes
**As of:** 2026-10-01: midnight-bench `10fcc6b`, midnight-mandate `28f95d1`, `mn` 0.5.2 at `54cf81d` (`main`)

This is context, not instructions: what exists, what the other two
repositories need from `mn`, and what was learned on ledger 9 the hard way.
The decisions marked **open** are the user's.

**One session edits each repository.**
- **The `mn` session** edits only `mn`, and reads midnight-bench and
  midnight-mandate without changing them.
- **This session** edits only midnight-bench and midnight-mandate, and reads
  `mn` without changing it.
- **Changes the other side needs** go through the user, not into the other
  session's repository.

## 1. The three repositories

| Repository | Path | What it is |
|---|---|---|
| midnight-bench | `~/Development/midnight-bench` | An independent implementation of MIP-0012 (custody), MIP-0013 (device authorisation), Passport's signature-schemes draft and scoped-grants draft: a 30-circuit account contract (`account/contract/Account.compact`), a runtime-free TypeScript library (`account/src/`), and a ledger-9 localnet package (`chain/`) |
| midnight-mandate | `~/Development/midnight-mandate` | `@kuiralabs/midnight-mandate`, the Midnight counterpart of `@kuiralabs/arc-mandate`: an MCP connector that lets an agent spend inside a scoped grant on an account. It links midnight-bench's two packages, `@kuiralabs/midnight-account` (the library) and `@kuiralabs/midnight-account-chain` (the chain code), with `file:` dependencies, and runs their built JavaScript (`npm run build` in each) |
| midnight-wallet-cli | `~/Development/tech-moderator/midnight-wallet-cli` | `mn`, your repository: today on ledger 8 |

Read first:
- `midnight-agents-internal/plan/PHASE_2.md` (until 18 October,
  `midnight-bench/docs/agent-cli-proposal.md`): the agreed plan; its
  progress is in that repository's `STATUS.md`.
- `midnight-bench/chain/README.md`: what runs on chain, and how.
- `midnight-mandate/README.md`: the connector.

## 2. Why `mn` matters to the other two

The plan gives `mn` two roles:
1. **The agent's fee wallet. This is the next blocker.** The connector holds
   only grant keys, never Night or Dust. Its `pay` tool is deliberately not
   built until `mn` on ledger 9 can balance and submit the agent's
   transactions. That was the user's decision: fees wait for `mn`.
2. **An owner front door, later:** `mn grant` commands to issue, list and
   revoke grants. Today the owner side is midnight-bench's
   `chain/cli/owner.ts`. The final form is a phone app.

## 3. The ledger-9 stack that actually runs

All of this runs together on the localnet in `midnight-bench/chain/infra/`:

| Component | Version |
|---|---|
| Ledger | 9.1.0.0-rc.5 (`@midnightntwrk/ledger-v9` 1.0.0-rc.5) |
| Node | `midnightntwrk/midnight-node:2.1.0-rc.2` |
| Indexer | built from midnight-indexer main at `3e9f6374`, image `midnight-bench/indexer-standalone:4.4.0-rc.5-3e9f6374`; no published image is on ledger rc.5 |
| Proof server | `midnightntwrk/proof-server:9.0.0-rc.8` |
| midnight-js | 5.0.0-rc.1 (contracts, types, protocol, providers), testkit-js 5.0.0-rc.1 |
| Wallet SDK | `@midnightntwrk/wallet-sdk` 2.0.0-rc.0: one barrel package, not the split `wallet-sdk-*` packages `mn` uses |
| compact-runtime | 0.20.0 (Compact 0.35.0); the account is built with `--feature-zkir-v3` |

How to use the localnet:
- **Endpoints** (`midnight-bench/chain/src/localnet.ts`): node `9944`,
  indexer `8088` at `/api/v4/graphql` (WebSocket `/api/v4/graphql/ws`),
  proof server `6300`. The network id is `undeployed`.
- **Scope names.** ledger-v9 and the wallet SDK publish under
  `@midnightntwrk/` (no hyphen); midnight-js stays under `@midnight-ntwrk/`.
- **Genesis wallets.** testkit-js lists four funded dev-preset seeds. Here:
  - `…01` pays the owner's fees;
  - `…02` pays the agent's fees, in midnight-bench's own scripts;
  - `…03` is the merchant the agent pays.
- **Accounts on the localnet:**
  - `e7df873bec0431d7cfeeb6e328e9df7e6f0334a32bc84d876aad9571dea2f680`,
    born on a JubJub owner key. Default profile, records in
    `chain/.state/`.
  - `7b8b62d2a030f6714f87bb075a7770fef06ef00c626589301420a9aa19e3dbcb`,
    born on a secp256k1 (k1) owner key. Profile `k1`, records in
    `chain/.state/k1/`, used with `BENCH_PROFILE=k1`.

`mn`'s own localnet images (node 1.0.0, indexer 4.3.3, proof server 8.1.0)
are ledger 8 and can't host this. Its `undeployed` network with endpoint
overrides should point at the ports above.

## 4. What the connector needs from `mn`: the fee wallet

The seam is the DApp connector API that `mn serve` already implements,
reached through `midnight-wallet-connector` (`createWalletClient({ url,
networkId })`). The connector holds its own grant keys, builds and proves
its transaction with midnight-js 5 against the proof server, and asks the
wallet only to make it payable and send it.

What it needs, on ledger 9:
1. **`balanceUnsealedTransaction(tx)`** on a serialized ledger-v9
   `Transaction<SignatureEnabled, Proof, PreBinding>`. It must pay the fee
   in Dust and add whatever balancing the transaction lacks.
   - **Unsealed is required, not optional.** Under the node's shipped cost
     model, a grant spend's whole transcript lands in the fallible section
     (the ledger's `partitionTranscripts` budgets the guaranteed section by
     time to dismiss). The connector API's own documentation says
     `balanceSealedTransaction` can't properly balance a transaction with
     fallible sections.
   - **Shielded value is already balanced.** A grant spend's Night is
     balanced inside the transaction: the account's coin goes in, and the
     payee's coin and the change come out. The wallet should normally only
     pay the fee.
   - **Composed transactions.** A payment to a contract is one transaction
     with one intent holding two contract calls: the payer's grant twin and
     the payee's claim (`midnight-bench/chain/src/compose.ts`). Balancing
     must keep that intent whole. The ledger pairs a coin with its claim by
     segment, so moving or splitting the intent breaks the transaction.
2. **`submitTransaction(tx)`** for the balanced, sealed transaction. The
   connector watches the result itself through the indexer, so a `void`
   return is fine.
3. **Dust on ledger 9.** Fees are Dust: the fee wallet needs Dust
   registration and the ledger-9 Dust wallet (the V2 variant in wallet-sdk
   2.x).
4. **Consent, in a way an agent can live with.** Today `mn serve` asks
   in the terminal, or approves everything with `--approve-all`. An agent
   can't answer a prompt, and approving everything is too wide for a wallet
   that should only pay fees.

   **Open, and a suggestion only:** a policy that approves balancing which
   adds nothing but the fee. The grant, enforced by the chain, is the limit
   on what the agent spends.

The connector doesn't need `mn`'s `signData`, `makeTransfer` or
`makeIntent`. Its spends are signed with its own grantee key, inside the
circuit's challenge.

## 5. What `mn grant` would build on, later

Everything the owner does is in midnight-bench's chain package, on the
ledger-9 stack above:

| Need | Where |
|---|---|
| Owner session: device key, encryption-key rotation safety, coin store | `chain/src/session.ts` |
| Gated calls on either owner arm (`_with_jubjub` / `_with_k256`) | `chain/src/ownerCalls.ts` |
| Issue (rotate before share, re-seal, the grant mailbox), revoke, revoke-all, and the roster with crash recovery | `chain/src/issuance.ts` |
| The grant mailbox: the response sealed into the account's inbox | `src/grants/mailbox.ts`, `chain/src/mailbox.ts` |
| Grant request and sealed-response links | `src/grants/messages.ts` |
| A working owner CLI to mirror | `chain/cli/owner.ts` (`status`, `grants`, `issue <link> [--yes]`, `revoke <id \| slot>`, `revoke-all`, `--json`) |

The owner device on the k1 arm, which is the arm `mn` would sign with:
- **What it signs.** The owner device signs ECDSA over secp256k1 with the
  32-byte challenge `h` itself as the digest: raw-digest signing, not
  ECDSA-SHA256 over `h`. The grant arm hashes again, which the device arm
  does not. midnight-bench signs with `@noble/curves` (`account/src/crypto/k1.ts`,
  `chain/src/device.ts`).
- **Which key.** The plan uses a dedicated secp256k1 key from the seed, not
  the Night key, which signs BIP-340 Schnorr and is the wallet's own.

  **Open:** its derivation path.
- **Its account.** An account born on a k1 key is deployed with
  `BENCH_PROFILE=<name> node scripts/deploy.ts k1`, in waves, with the
  maintenance authority retired. A k1-gated `add_device` enrols only JubJub
  keys, by the schemes draft's migration rule.
- **Cost.** Every grant issue rotates `enc_key` and re-seals every live read
  grant, two inbox writes each, about 48 s per grant on the localnet.

## 6. Things in `mn` that touch this work

1. **`signData` doesn't follow the connector spec**
   (`src/lib/dapp-connector.ts:598-640`):
   - It signs the decoded payload with the Night key (BIP-340) and adds no
     prefix. The spec says "data to sign will be prepended with right
     prefix", and the grants draft takes that prefix to be
     `midnight_signed_message:32:`.
   - It returns no `scheme` field. MIP-0003 (Accepted) adds an optional
     `scheme` defaulting to `schnorr_bip340`, and the connector API
     4.1.0-beta.1 declares `ecdsa_secp256k1_sha256`.

   This matters only for read-only grantees under envelope 1, not for the
   connector's spends.
2. **`mn` can't be imported.** It ships bundles only, with no exports and no
   plugin hook, so midnight-mandate uses it over the connector protocol, not
   as a library.
3. **The Rust Dust sidecar** pins `midnight-ledger = "=8.1.0"`.

## 7. Ledger-9 pitfalls already met

Each is written up with a reproduction in `midnight-bench/docs/findings/`:
- **Maintenance inserts.** compact-js 3.0.0 (rc.0 to rc.3) wraps maintenance
  inserts at operation version `'v3'`. ZKIR v3 keys (`verifier-key[v7]`)
  need `'v4'`. midnight-bench builds the update by hand
  (`chain/src/maintenance.ts`).
- **Composing calls to two contracts.** midnight-js 5's scoped transactions
  batch calls to one contract only (`ScopedTransactionIdentityMismatchError`).
  A receive is always built as a deposit, with an output for the caller's
  wallet to fund.
- **Unshielded deposits.** A plain `receiveUnshielded` deposit fails with
  custom error 231 (`OutsideTimeToDismiss`), 21 µs over the bound. The
  node's shipped cost model is about twice `LedgerParameters.initialParameters()`,
  so a client that checks cost with the initial parameters accepts what the
  node refuses. midnight-bench runs on the shielded path.
- **Paying a third party's shielded key.** midnight-js needs that key's
  encryption public key (`additionalCoinEncPublicKeyMappings`), or it
  refuses to build the output.
- **The network id.** `setNetworkId('undeployed')` must run before
  midnight-js builds anything.
- **A contract's own coins.** They're found through the indexer's
  `contractActions` subscription and each transaction's `zswapLedgerEvents`
  (`chain/src/coins.ts`).
- **Proving keys.** Grant circuits need 94 to 224 MB each. The connector
  fetches them once, checks them against its pinned build and the account
  on chain, and caches them (`npm run artifacts`). The chain package takes
  their directory as a parameter, since it ships without them.

## 8. Checking it still works

```
cd ~/Development/midnight-bench/chain/infra && docker compose up -d
cd ~/Development/midnight-bench && npm test                # 312 tests
cd ~/Development/midnight-mandate && npm test && npm run e2e   # 21 tests; e2e ~15 min, through MCP
cd ~/Development/midnight-bench/chain && node cli/owner.ts status
```

`npm run e2e` pairs a throwaway agent and has the owner issue its grant. It
checks the connector learns the grant from chain and accepts the fallback
link, then revokes the grant and checks the re-request.

## 9. Open decisions, all the user's

- **The k1 owner key's derivation path**, in `mn`.
- **The fee wallet's consent policy** for an agent, for example fee-only
  balancing.
- **Test grants on the accounts.** Account A's grants spent to their cap
  have expired, so rotations no longer re-seal to them. One live grant, left
  by an early e2e run, expires on 2026-10-02. `revoke-exhausted` revokes
  grants spent to their cap with one rotation; it has run on the k1
  account's test grant.
- **Publishing.** midnight-bench's library has to be published before
  midnight-mandate can be. Nothing has been published or pushed.
