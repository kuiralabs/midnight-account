# chain

The account contract on a local ledger-9 network. This package builds the same
`../contract/Account.compact` as the root package, with Compact 0.35.0 in place
of 0.34.0. The reason is the SDK: midnight-js 5.0.0-rc.1 and the wallet SDK
2.0.0-rc.0 run on compact-runtime 0.20.0, which only a 0.35.0 build targets.
The root package keeps 0.34.0, because OpenZeppelin's simulator is still on
runtime 0.19.0.

## The stack

Every component is on ledger 9.1.0.0-rc.5:

| Component | Version |
|---|---|
| Compact | 0.35.0 (runtime 0.20.0) |
| midnight-js | 5.0.0-rc.1, with testkit-js 5.0.0-rc.1 |
| Wallet SDK | `@midnightntwrk/wallet-sdk` 2.0.0-rc.0 |
| Node | `midnightntwrk/midnight-node:2.1.0-rc.2` |
| Indexer | built from midnight-indexer main at `3e9f6374` |
| Proof server | `midnightntwrk/proof-server:9.0.0-rc.8` |

The public networks (Preview, Preprod) still run ledger 8. Midnight's
compatibility matrix does not cover ledger 9 yet.

The indexer has to be built from source:
- Every published ledger-9 indexer image is 4.4.0-rc.2, which is on ledger rc.3.
- Newer indexers exist only as source.

Node 2.1.0-rc.2 is the newest node version the indexer carries metadata for.

## Running

Build the indexer image once. Use the release profile, which is the Dockerfile's default:

```
git clone https://github.com/midnightntwrk/midnight-indexer && cd midnight-indexer
git checkout 3e9f6374
docker build --build-arg RUST_VERSION=$(sed -nr 's/channel = "(.*)"/\1/p' rust-toolchain.toml) \
  -t midnight-bench/indexer-standalone:4.4.0-rc.5-3e9f6374 -f indexer-standalone/Dockerfile .
```

Start the localnet. The indexer needs a 32-byte hex secret in `infra/.env`, which git ignores:

```
cd infra
echo "APP__INFRA__SECRET=$(openssl rand -hex 32)" > .env
docker compose up -d
```

Compile with keys, then deploy:

```
npm install
npm run compile                    # 30 circuits, about 4 GB of proving keys
node scripts/deploy.ts
```

## Deploying

The whole roster's verifier keys come to 73,806 bytes. A single deploy is
refused by the fee computation before any transaction exists: `exceeded block
limit in transaction fee computation`. The grants draft (section 6.7) measured
the same.

`scripts/deploy.ts` therefore deploys in waves:
1. **The deploy transaction.** It carries the two deposits and the eight
   circuits of the arm the account is born on.
2. **Maintenance updates.** `src/maintenance.ts` adds every other circuit's key,
   packed to 25,000 bytes per update. That is the draft's budget, below the
   ceiling it measured between 29,484 and 32,229 bytes.

On this localnet that is four transactions in about 75 seconds. Then
midnight-js's own `findDeployedContract` checks every on-chain key against the build.

The maintenance updates are built by hand on the ledger-v9 API, not through
midnight-js's `submitInsertVerifierKeyTx`:
- compact-js, in every 3.0.0 release so far, wraps inserted keys at
  contract-operation version `'v3'`, which expects a `verifier-key[v6]` header.
- A ZKIR v3 build writes `verifier-key[v7]`, which needs version `'v4'`.
- So the SDK path fails for any ZKIR v3 contract before a transaction exists.
- The update built here is the one compact-js builds, at the version the key
  actually carries.

The last update also retires the maintenance authority (the grants draft,
section 6.7): it replaces the authority with an empty committee at threshold
1, which can sign nothing. After it, no one can change the contract's rules.

`scripts/completeDeploy.ts` resumes an interrupted deploy. It inserts only
the entry points that are still blank, and leaves a finished account as it
is.

The owner's key material is written to `.state/`, which git ignores:
- the JubJub device key
- the boot salt
- the X25519 account encryption key

The maintenance authority's key is written to the level private-state store in
`midnight-level-db/`.

## The account on chain

After the deploy, these scripts run the account's life as its parties see
it. Each one proves on the local proof server and submits to the node:

| Script | Who | What |
|---|---|---|
| `scripts/owner.ts` | owner | activates the boot device; the unshielded deposit it then tries is refused (below) |
| `scripts/depositShielded.ts` | anyone | `deposit_shielded`, with the InboxEntry sealed to `enc_key` read from chain |
| `scripts/discoverCoins.ts` | owner | the inbox walk (MIP-0012 section 6.5) |
| `scripts/ownerShielded.ts` | owner | `withdraw_shielded_with_jubjub` to the genesis wallet, then the change backfilled by `append_inbox_with_jubjub` |
| `scripts/agentRequest.ts <account> [slot]` | agent | a grant request: JubJub grantee key, X25519 read key, origin, slot, merchant |
| `scripts/issueGrant.ts [seconds]` | owner | rotate before share, re-seal to the other live read grants, `issue_grant_with_jubjub`, the sealed view |
| `scripts/agentSpend.ts [slot]` | agent | pays the merchant under the grant from its own wallet; an over-cap payment is refused |
| `scripts/admissionExpiry.ts <slot> [hold]` | agent | proves while live, holds, submits: refused after `expires_at`, included before it |
| `scripts/agentStatus.ts [slot]` | agent | what the agent sees through its view |

Four wallets take part: the owner pays from genesis seed `…01`, the agent
from `…02`, and the merchant is `…03`'s shielded address.

Nothing is kept that the chain can give back:
- The owner's device use counter is recovered from the `devices` set.
- Both coin stores are rebuilt by the inbox walk on every session.
- The owner keeps every encryption secret it has held, so its walk reads the
  whole inbox. A delegate holds only the current one.

### Coin discovery

The walk verifies each opened entry against the ledger's own `zswapOutput`
events for the account:
- The commitment is recomputed with the ledger's `runtimeCoinCommitment`.
- The event carries the coin's `mt_index`, so no position window or candidate
  retry is needed.
- A coin is spent when its nullifier (`runtimeCoinNullifier`, with the
  contract as sender) is among the account's `zswapInput` events.

`deposit_shielded` is permissionless, so the inbox can hold anything
192 bytes long. The walk skips any entry it cannot open, including one whose
ephemeral key is of low order, where the X25519 derivation itself fails. It
treats every such entry as inert noise (grants draft section 8 item 4), so no
depositor can stop the walk.

The events come from the indexer's `contractActions` subscription, which
lists a contract's transactions by address. MIP-0012 records that surface as
an ecosystem dependency; the indexer at `3e9f6374` has it.

### A grant, end to end

The draft's flow, with no step skipped:
1. **The agent's request** carries its grantee key, its read key and the
   merchant's coin key.
2. **The owner** checks both keys (section 3.3, section 8 item 1), then
   rotates before share (section 8 item 2):
   - `rotate_enc_key_with_jubjub`
   - one `append_inbox_with_jubjub` per held coin
   - a re-seal of the new secret to every other live read grant
3. **The owner issues** the grant under the boot device and seals the new
   secret to the read key in a 94-byte GrantViewSeal (section 8 item 3).
4. **The agent** opens the view and checks that `X25519(secret, 9)` is
   `enc_key`. Then it walks the inbox and pays the merchant with
   `withdraw_shielded_with_grant_jubjub`, sealing the change entry itself.

Neither party can lose track through a crash:
- **The owner** writes its roster before each step. A read grant is marked
  for re-seal before a rotation blinds it; a new grant is written before it
  is issued. The next run finishes what the last one left.
- **Unknown read grants.** A live read grant on chain that the roster holds
  no key for is surfaced as requiring reconnection.
- **Re-seals** go only to the key the record's `read_pk_hash` names.
- **Rotation secrets** are written before the rotation is submitted, and
  none is ever dropped.
- **The agent** records a spend as pending before submitting it. Its
  running spend is checked against the record's `spent_commit` on every
  session and before every spend, and a pending spend is counted once that
  commitment shows it landed.

Measured on this localnet, with one held coin:
- Issuing a read grant takes three transactions: rotation 48 s (two
  transactions), then issue 24 s.
- Each grant spend takes about 30 s.

The runs check each outcome on chain:
- **Payment.** The merchant's coin is found by its commitment in the
  transaction's events. The change is found by the agent's next walk.
- **Over the cap.** A payment that would exceed the cap fails the circuit's
  own assert before any proof exists.
- **Admission expiry.** A spend proved while the grant is live and held
  173 s is included if submitted before `expires_at`. Submitted after it,
  the node refuses it from the mempool, with custom error 104: `guaranteed
  execution would fail: mismatch between expected (<[01]: b1>) and actual
  (<[-]: b1>) read`. The proof recorded the block-time comparison as true;
  at admission it reads false. The record's nonce and the coin are untouched.

### Findings

- **An unshielded deposit is refused by the fee computation.**
  `deposit_unshielded` fails with custom error 231,
  `FeeCalculationError::OutsideTimeToDismiss`. Under the on-chain ledger
  parameters (read from the indexer's `block.ledgerParameters`), validation
  plus guaranteed cost comes out 21 µs over the time-to-dismiss bound.
  `scripts/diagnoseDeposit.ts` reproduces it. The shielded path runs instead.
- **A grantee must know the change coin before proving.** It seals the change
  entry, which the challenge covers, before the proof exists. The change coin's
  nonce is Compact's stdlib evolution of the spent nonce:
  `transientHash([Field("midnight:kernel:nonce_evolve/2"), degradeToTransient(nonce)])`.
  It is checked here against a change the chain created. The draft leaves
  sealing to the grantee (section 6.5), so every grantee depends on this
  stdlib detail. The draft does not name it.
- **Paying a pinned shielded recipient needs its encryption key.** The grant
  pins the merchant by coin public key (`recipient_kind` 2). midnight-js still
  refuses to build the output without the recipient's encryption public key:
  it encrypts the output so the recipient's wallet finds the coin. So the
  grantee needs the merchant's full shielded address, off chain. Neither the
  grant nor the request carries it.
