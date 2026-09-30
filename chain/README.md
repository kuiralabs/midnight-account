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

`scripts/completeDeploy.ts` resumes an interrupted deploy. It inserts only
the entry points that are still blank.

The owner's key material is written to `.state/`, which git ignores:
- the JubJub device key
- the boot salt
- the X25519 account encryption key

The maintenance authority's key is written to the level private-state store in
`midnight-level-db/`.
