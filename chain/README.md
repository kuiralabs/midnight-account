# chain

The account contract's SDK on ledger 9. This package builds the same `../account/contract/Account.compact` as the library, with the same Compact 0.36.0: midnight-js 5.0.0 and the wallet SDK 2.0.0 run on compact-runtime 0.21.0, which a 0.36.0 build targets, and the library's tests run the contract on that runtime too. The contract exports 32 circuits: MIP-0033's 30-circuit roster, plus `append_inbox_batch` on both device arms.

## The stack

The libraries the SDK is built and tested with (`package.json`, dev dependencies):

| Component | Version |
|---|---|
| Compact | 0.36.0 (runtime 0.21.0) |
| midnight-js | 5.0.0, with testkit-js 5.0.0 (midnight-js-network-id 5.0.0-rc.5, its last release) |
| Ledger | `@midnightntwrk/ledger-v9` 1.0.0, `@midnightntwrk/onchain-runtime-v4` 4.0.0, compact-js 3.0.0 |
| Wallet SDK | `@midnightntwrk/wallet-sdk` 2.0.0 |

The SDK does not bring its own copy of Midnight's libraries: compact-js, compact-runtime, the midnight-js packages, ledger-v9 and onchain-runtime-v4 are peer dependencies, so the application installs one copy of each. Each peer accepts exactly two versions, the ledger-9 finals above or the set stagenet runs (compact-runtime 0.18.0-rc.1, midnight-js 5.0.0-beta.6, ledger-v9 1.0.0-rc.3, onchain-runtime-v4 4.0.0-rc.3), and the package ships a build of the contract for each (`Account`, and `AccountStagenet` from Compact 0.33.0-rc.2); `src/build.ts` loads the one that matches the installed compact-runtime. `test/oneRuntime.test.ts` holds the onchain-runtime-v4 peer to the version midnight-js-protocol pins.

The local network in `infra/docker-compose.yml` pins:

| Component | Image |
|---|---|
| Node | `midnightntwrk/midnight-node:2.1.0-rc.2` |
| Indexer | `midnight-bench/indexer-standalone:4.4.0-rc.5-3e9f6374`, built locally from midnight-indexer at commit `3e9f6374` |
| Proof server | `midnightntwrk/proof-server:9.0.0-rc.8` |

The compose file was written on 30 September 2026 for the ledger-9 release candidates (its header gives ledger 9.1.0.0-rc.5) and has not changed since. At that time no published indexer image was on ledger rc.5, so the indexer is built from source, and node 2.1.0-rc.2 was the newest node version that indexer carried metadata for. This repository records no run of the current package set (ledger-v9 1.0.0) against it.

Preview, Preprod and Mainnet run ledger 9. The account has not been run on any of them: it has been run on a local ledger-9 network and, with stagenet's library set, on stagenet.

## Running

Build the indexer image once. Use the release profile, which is the Dockerfile's default:

```
git clone https://github.com/midnightntwrk/midnight-indexer && cd midnight-indexer
git checkout 3e9f6374
docker build --build-arg RUST_VERSION=$(sed -nr 's/channel = "(.*)"/\1/p' rust-toolchain.toml) \
  -t midnight-bench/indexer-standalone:4.4.0-rc.5-3e9f6374 -f indexer-standalone/Dockerfile .
```

Start the local network. The indexer needs a 32-byte hex secret in `infra/.env`, which git ignores. The compose project is named `midnight-bench-localnet`:

```
cd infra
echo "APP__INFRA__SECRET=$(openssl rand -hex 32)" > .env
docker compose up -d
```

Compile with keys:

```
npm install                        # in the repository root; it builds the library
npm run compile                    # in chain/: the 32 circuits, with proving keys
npm run compile:stagenet           # the stagenet build, with Compact 0.33.0-rc.2
```

This repository holds the library and the SDK. Applications, such as `mn grant` in [midnight-cli](https://github.com/kuiralabs/midnight-cli), supply the rest: the wallet that pays, the stores, the command line, and the deploys, grants and payments themselves.

## Networks

The SDK knows the networks the account runs on (`KNOWN_NETWORKS`, from the `context` and `browser` entry points). Each names its id, its name in midnight-wallet-connector, the build that runs it, and its node and indexer. An application picks one with `knownNetwork(name)`, or with no name the one its install's build runs, and gives the endpoints with its own proof server to `networkOf`. A network the build does not run is refused (`NetworkBuildMismatchError`), as is a name the list does not hold (`UnknownNetworkError`). Nothing in the SDK reads the list itself.

| Name | Build | Node | Indexer |
|---|---|---|---|
| `undeployed` | `Account` (the ledger-9 finals) | `http://127.0.0.1:9944` | `http://127.0.0.1:8088/api/v4/graphql` |
| `stagenet` | `AccountStagenet` (stagenet's set) | `https://rpc.stagenet.shielded.tools` | `https://indexer.stagenet.shielded.tools/api/v4/graphql` |

## Deploying

The whole roster's verifier keys do not fit one transaction. A single deploy is refused by the fee computation before any transaction exists: `exceeded block limit in transaction fee computation`. MIP-0033 (section 6.7) records the same.

The deploy (`src/deploy.ts`) therefore goes in waves:
1. **The deploy transaction.** It carries the two deposits and the eight circuits of the arm the account is born on.
2. **Maintenance updates.** `src/maintenance.ts` adds every other circuit's key, packed to 25,000 bytes per update. That is MIP-0033's budget, below the ceiling it measured between 29,484 and 32,229 bytes.

Then midnight-js's own `findDeployedContract` checks every on-chain key against the build. On 30 September 2026, with the 30-circuit contract built by Compact 0.35.0, the roster's keys came to 73,806 bytes and the deploy took four transactions in about 75 seconds on the local network.

The maintenance updates are built by hand on the ledger-v9 API, not through midnight-js's `submitInsertVerifierKeyTx`:
- compact-js before 3.0.0 (2.5.5-rc.7, which stagenet's set pins, and 3.0.0-rc.3) wraps inserted keys at contract-operation version `'v3'`, which expects a `verifier-key[v6]` header.
- A ZKIR v3 build writes `verifier-key[v7]`, which needs version `'v4'`, so on those versions the SDK path fails before a transaction exists.
- compact-js 3.0.0 binds `'v4'` on ledger 9. The update built here is the one compact-js builds, at the version the key carries, so it works under either.

The last update also retires the maintenance authority (MIP-0033, section 6.7): it replaces the authority with an empty committee at threshold 1, which can sign nothing. After it, no one can change the contract's rules.

`completeDeploy` resumes an interrupted deploy. It inserts only the entry points that are still blank, and leaves a finished account as it is.

The owner's key material is written, before the deploy is submitted, to the stores the application gives (`src/ownerStore.ts`): the device key through its device keys, the boot salt and the X25519 account encryption key through its owner store. The maintenance authority's key is written to the private-state store at the location the application names.

## The account on chain

The owner's gated calls go through one API that picks the circuit of the device's arm, `_with_jubjub` or `_with_k256` (`src/ownerCalls.ts`). The agent's grant spends do the same by the grantee key's arm.

The owner's code runs over any wallet. Anything that offers midnight-js's wallet and submit providers (`FeeWallet` in `src/providers.ts`; a wallet behind a DApp connector, say) can pay. An application uses the SDK's entry points with a context and ports of its own (`../docs/sdk-surface.md`).

Nothing is kept that the chain can give back:
- The owner's device use counter is recovered from the `devices` set.
- Both coin stores are rebuilt by the inbox walk on every session.
- The owner keeps every encryption secret it has held, so its walk reads the whole inbox. A delegate holds only the current one.

### Coin discovery

The walk verifies each opened entry against the ledger's own `zswapOutput` events for the account (`src/coins.ts`):
- The commitment is recomputed with the ledger's `runtimeCoinCommitment`.
- The event carries the coin's `mt_index`, so no position window or candidate retry is needed.
- A coin is spent when its nullifier (`runtimeCoinNullifier`, with the contract as sender) is among the account's `zswapInput` events.

`deposit_shielded` is permissionless, so the inbox can hold anything 192 bytes long. The walk skips any entry it cannot open, including one whose ephemeral key is of low order, where the X25519 derivation itself fails. It treats every such entry as inert noise (MIP-0033 section 8 item 4), so no depositor can stop the walk.

The events come from the indexer's `contractActions` subscription, which lists a contract's transactions by address. MIP-0012 records that surface as an ecosystem dependency; the indexer at `3e9f6374` has it.

### A grant, end to end

MIP-0033's flow, as `src/issuance.ts` and `src/agent.ts` run it:
1. **The agent's request** carries its grantee key, its read key, the payee it asks to pay, and optionally the contract that must call the account.
2. **The owner** checks both keys (section 3.3, section 8 item 1) and the issue rules (section 5.1), then rotates before share (section 8 item 2): `rotate_enc_key` on the device's arm, then, in as few appends as possible, every held coin re-encrypted, the new secret sealed to every other owner device, and a re-seal to every other live read grant. Appends go four entries at a time with `append_inbox_batch`, and a lone entry with `append_inbox`.
3. **The owner issues** the grant under its device, then appends the response, sealed to the read key, together with the grant's view for every other owner device (see the grant mailbox, below).
4. **The agent** finds the response in the mailbox, checks it against the grant record and checks that its secret's X25519 public key is `enc_key`. Then it walks the inbox and pays with `withdraw_shielded_with_grant_jubjub` (or `_k256`), sealing the change entry itself.

Neither party can lose track through a crash:
- **The owner** writes its roster before each step. A read grant is marked for re-seal before a rotation blinds it; a new grant is written before it is issued. The next run finishes what the last one left.
- **Interrupted issues.** One that landed is sealed on the next run. One that left nothing on chain is kept as `issuing` while its transaction could still land, an hour plus a margin by midnight-js's expiry, then marked `abandoned`.
- **Unknown read grants.** A live read grant on chain that the roster holds no key for is surfaced as requiring reconnection.
- **Re-seals** go only to the key the record's `read_pk_hash` names.
- **Rotation secrets** are written before the rotation is submitted, and none is ever dropped.
- **Revocations.** A revocation records the rotation it owes before it is submitted, so the rotation happens once, however many grants it revoked. A revocation that never landed is retried, and its grant is never re-sealed in the meantime.
- **Change coins** are recorded before the spend that creates them. Each session open backfills any recorded change the chain created but no inbox entry describes.
- **The use counter** is re-read from the `devices` set after every gated call, whether or not the call landed.
- **The agent** keys its running spend by grant incarnation (the grant id with `issued_at`), so a re-issued grant starts from zero. It records a spend as pending before submitting it. Its running spend is checked against the record's `spent_commit` on every session and before every spend, and a pending spend is counted once that commitment shows it landed.

### The grant mailbox

The owner's response to a grant request travels on chain, sealed to the agent's read key (`../account/src/grants/mailbox.ts`, `src/mailbox.ts`). MIP-0033 leaves the response channel open (section 9.6); the mailbox is this repository's own format.
- **What it is.** Two inbox entries carry the scope's salt and object, its `rp_id_hash`, the caller it is pinned to, if any, and the account secret.
- **Finding it.** The agent computes its grant id, walks the inbox with its read key, and checks the message against the record's commitments and `enc_key`.
- **Re-seals.** After a rotation they arrive the same way, so the agent picks up the new secret by reading the chain again.
- **Fallback.** The owner also hands the same sealed message to its courier, and an issue returns it, which an application can show as a link or a QR code. Nothing in it is in clear, and the agent verifies it exactly as a mailbox message. An agent session opened with `mailboxOnly` ignores it.
- **Grant requests** travel as a link (`midnight-mandate:grant-request?r=…`, the prefix `../account/src/grants/messages.ts` defines): 276 characters with a 16-byte `client_id` and no caller pin, up to about 600 with the longest the form admits. An agent shows it and an owner's issue takes it.

### On chain

These runs and measurements were made on the local network between 30 September and 1 October 2026, with Compact 0.35.0, midnight-js 5.0.0-rc.1 and ledger-v9 1.0.0-rc.5, on the 30-circuit contract, before `append_inbox_batch` existed (each inbox entry then took its own `append_inbox` transaction).

The first grant, with one held coin:
- Issuing a read grant took three transactions: rotation 48 s (two transactions), then issue 24 s.
- Each grant spend took about 30 s.
- **Payment.** The merchant's coin was found by its commitment in the transaction's events. The change was found by the agent's next walk.
- **Over the cap.** A payment that would exceed the cap failed the circuit's own assert before any proof existed.
- **Admission expiry.** A spend proved while the grant was live and held 173 s was included if submitted before `expires_at`. Submitted after it, the node refused it from the mempool, with custom error 104: `guaranteed execution would fail: mismatch between expected (<[01]: b1>) and actual (<[-]: b1>) read`. The proof recorded the block-time comparison as true; at admission it read false. The record's nonce and the coin were untouched.

The mailbox:
- **Learned from chain alone.** An agent ignoring every file learned a new grant from the mailbox and paid under it.
- **Re-seals arrive.** An older grant's re-seal arrived through the mailbox.
- **Other readers.** The owner's coin walk skipped every mailbox entry.
- **Cost.** Each message was two appends, about 48 s together.

Beyond the first grant:
- **Both owner-device arms.** A k1-born account activated, withdrew and backfilled with `_with_k256` circuits, then issued a grant with `issue_grant_with_k256`.
- **Both grantee arms.** A secp256k1 grantee under envelope 0 paid with `withdraw_shielded_with_grant_k256`. Envelope-1 grantees are read-only, by MIP-0033 section 3.2.
- **Paying a contract.** The owner's `withdraw_shielded_to_contract_with_jubjub` and an agent's `withdraw_shielded_to_contract_with_grant_jubjub` each landed in one transaction with the payee's `deposit_shielded` claim (`src/compose.ts`), and the payee's own walk found the coin.
- **In flight.** A spend proved before a deposit, or before a revocation, was refused from the mempool on the read that changed: `round`, or the record's `active`.
- **Revocation.** `revoke_grant` and `revoke_all_grants`, each followed by the rotation. Afterwards the revoked agent's view still opened, to a secret that is no longer `enc_key`, so the agent refused to act on it ("reconnect to the owner"). After revoke-all, its record was gone as well.

### Findings

From the same runs:
- **An unshielded deposit was refused by the fee computation.** `deposit_unshielded` failed with custom error 231, `FeeCalculationError::OutsideTimeToDismiss`. Under the on-chain ledger parameters (read from the indexer's `block.ledgerParameters`), validation plus guaranteed cost came out 21 µs over the time-to-dismiss bound. The shielded path runs instead.
- **The change coin is predictable, as MIP-0033 says.** A grantee seals the change entry, which the challenge covers, before the proof exists. MIP-0033 section 6.5 gives the change nonce as Compact's stdlib evolution of the spent nonce under `midnight:kernel:nonce_evolve/2`. It matched every change the chain created (`src/coins.ts`, `changeCoinOf`).
- **Paying a pinned shielded recipient needs its encryption key.** The grant pins the merchant by coin public key (`recipient_kind` 2). midnight-js still refuses to build the output without the recipient's encryption public key: it encrypts the output so the recipient's wallet finds the coin. So the grantee needs the merchant's full shielded address, off chain. Neither the grant nor the request carries it.
