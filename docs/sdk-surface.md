# The SDK's surface

What `@kuiralabs/midnight-account-chain` offers once it is an SDK, and what it asks of the application that uses it. The goals and the order of the work are in midnight-agents-internal, item 2J. This file is the design that work is held to; it changes only with approval.

## What it holds today that an SDK must not

Found by reading every module of the chain package, 18 October 2026.

| Ambient dependency | Where | What replaces it |
|---|---|---|
| The network's endpoints, read from the environment when a module loads, with local defaults | the local network's module, read by the providers, the indexer client and the reader | A network the application names, given to every entry point |
| The network id set process-wide on import | the local network's module; read back by the deploy and the maintenance updates | Set when the application names its network; a second network in one process is refused with a typed failure |
| Records written to a state directory chosen by environment variables and a profile name | the owner's record, the roster, the agent's vault, the request and response files | The application's stores, through the ports below |
| Proving keys located by environment variables | the profile module | An artefact source the application names |
| Progress printed with `console.log` | the timings, the roster's steps, the coin backfill, the fetch of a large key | Events to a progress listener |
| The wall clock read directly | the issuing window, the owner's view of expiry | A clock the application gives, the system clock by default |
| Private-state databases under the working directory | midnight-js's default, used unless a path is named | A location the application names, always |
| The deploy and its completion, kept as scripts | the scripts directory, which the driver imports | An owner entry point of the SDK |
| A test agent's vault, a test network's seed wallets, the owner's command line, the driver for `mn` | the agent module, the seed wallets, the command line, the driver | The applications: midnight-bench and `mn` |

## The network and the context

An application describes its network once (its id and its node, indexer and proof-server endpoints) and builds a **context** from it: the network, where the proving keys come from, the progress listener and the clock. Every entry point takes the context. Nothing in the SDK has a default endpoint, a default path or a default network.

## The ports

Each is a small interface the application supplies. The SDK ships an implementation only where the interface is a standard one or the implementation is generic.

| Port | What it does | Implementations |
|---|---|---|
| **Fee wallet** | Balances a transaction (adds the fee), submits it, and names the wallet's shielded keys | The application's own wallet in-process (`mn`); the SDK's adapter over the DApp connector's three calls, for any wallet behind `mn serve` or a browser extension |
| **Owner device** | The owner's key on one arm: its public key, and the authorisation it signs for a call | The SDK's JubJub and secp256k1 devices over a secret the application holds. A phone or passkey device later (2I) is another implementation |
| **Grantee** | The agent's grant key: its public key, and the authorisation it signs for a spend | The SDK's JubJub and secp256k1 grantees over a secret |
| **Owner store** | What the owner must remember between calls: the account's address, its boot salt, its encryption secrets (current, pending, retired), the change coins awaiting an inbox entry, the roster of issued grants and a rotation still owed. Read whole and written whole, atomically | The SDK's directory store, which reads and writes the layout every account so far was made with, so accounts made by `mn` 0.6.0-rc.9 and rc.10 and by the bench open unchanged |
| **Agent store** | Per grant incarnation, the running spend and the spends submitted but not settled; the owner's responses that arrived off chain | midnight-mandate's vault; the bench's vault |
| **Private-state location** | Where midnight-js keeps a party's private state (the coin store the witness reads, the maintenance authority's key) | Always named by the application |
| **Artefact source** | Where the proving keys are read from: a directory laid out as the compiler writes it, or the SDK's cache, which fetches each file when first needed and keeps it only if it matches the build's manifest | Both are the SDK's; the application names which, and where |
| **Clock** | The time, where the SDK judges time off chain | The system clock by default |
| **Progress listener** | Receives the SDK's progress as events: a step started and finished with its duration, a proving key fetched, a recovered interruption | The application shows them or not |

The owner store holds secrets and the agent store a running figure the protocol depends on. The SDK's rule for both is the same: a record is written before the step it records is submitted, so an interruption leaves nothing the next run cannot finish. The SDK makes the writes in that order; the store only has to write atomically.

## The entry points

Each is a module of its own in the package's exports; nothing else is exported.

| Entry point | For | Needs | Offers |
|---|---|---|---|
| **reader** | anyone | the context | An account's public state, its block time and verifier keys; a grant's standing for its grantee, and the grantee's grants found by slot; with the owner's secrets, what the account holds and its grants as the owner sees them. No wallet |
| **owner** | the account's owner | the context, a fee wallet, the owner device, the owner store | Deploy (in waves, with the remaining verifier keys inserted and the maintenance authority retired, resumable); activate the boot device; issue a grant from a request (validated, rotate-before-share, sealed to the mailbox); revoke one, several or all, with the rotation they owe; the grants spent to their cap; withdraw; add a device; finish an interrupted run |
| **agent** | a grantee | the context, a fee wallet, the grantee, the agent's read secret, the agent store | The grant request for a slot; the session on its grant: the coins it may spend, a payment to a coin key, a payment to a contract with the payee's claim, a payment proved now and submitted later |
| **deposit** | anyone | the context, a fee wallet | A shielded deposit into an account, sealed to its encryption key |
| **artefacts** | anyone who proves | nothing | The build's id, its release, and the checked cache |
| **connector** | an application whose wallet is behind the DApp connector | the connector's three calls | A fee wallet |
| **addresses** | anyone | nothing | Shielded addresses read as wallets write them, for one network |
| **errors** | everyone | nothing | The failures an application can tell apart: refused by the account's checks (with the reason), refused by the node, short of funds, a proving key not available, the network unreachable, a network conflict in one process, an interrupted run that is not finished yet |

The compiled contract, the circuit names and the ledger's types are exported for the applications that need to name them, read-only.

## What leaves the package

To midnight-bench, as the application that exercises the stack: the local network's preset and its seed wallets, the owner's command line, the bench's agent vault and request files, and the scripts. The driver goes once `mn` calls the SDK in its own process. Each removal is put to the user first.

## How the rules are kept

- A test scans the SDK's sources and fails on a read of the environment, a write to a path not given by the application, console output, the system clock outside the default clock, or an import of an application module.
- Every port has a test suite of its own that any implementation must pass. The SDK's directory store, mandate's vault and the bench's vault each run it.
- The package's exports are listed explicitly, and a test fails when a module is reachable that is not one of the entry points.
