# The SDK's surface

What `@kuiralabs/midnight-account-chain` offers as an SDK, and what it asks of the application that uses it. First written 18 October 2026, when the SDK was separated from the applications that drive it.

## What an SDK must not hold

Found by reading every module of the chain package, 18 October 2026, and each now replaced:

| Ambient dependency | What replaces it |
|---|---|
| The network's endpoints, read from the environment when a module loads | A network the application names, given to every entry point |
| The network id set process-wide on import | Set when the application builds its context; a second network in one process is refused with a typed failure |
| Records in a state directory chosen by environment variables and a profile name | The application's stores, through the ports below |
| Proving keys located by environment variables | An artefact source the application names |
| Progress printed with `console.log` | Events to a progress listener |
| The wall clock read directly | A clock the application gives, the system clock by default; a file's age is judged by the system clock that stamped it |
| Private-state databases under the working directory, encrypted with a password published in the package | A location and a password the application names; on Node every path absolute |
| The deploy and its completion, kept as scripts | The owner entry point |
| A test agent's vault, a test network's seed wallets, the owner's command line | Applications, which supply them; none is in this repository |

## The network and the context

An application describes its network once (its id and its node, indexer and proof-server endpoints, `networkOf`), choosing from the networks the SDK knows (`KNOWN_NETWORKS`) or naming its own, and builds a **context** from it: the network, where the proving keys come from, the progress listener and the clock. On Node the context is `accountContext`; in a page it is `contextOf`, over keys the page supplies. Every entry point that acts takes the context; the reader, which only reads, takes the network alone. Nothing in the SDK has a default endpoint, a default path or a default network. On Node every path it is given must be absolute; in a page the private-state database is named, not a path.

## The ports

Each is a small interface the application supplies. The SDK ships an implementation only where the interface is a standard one or the implementation is generic.

| Port | What it does | Implementations |
|---|---|---|
| **Fee wallet** | Balances a transaction (adds the fee), submits it, and names the wallet's shielded keys | The application's own wallet in its process; the SDK's adapter over the DApp connector's three calls (`connector` entry point), for any wallet behind `mn serve` or a browser extension |
| **Owner device** | The owner's key on one arm: its public key, the use counter of its live entry (recovered from chain, never stored), and the authorisation it signs for a gated call | The SDK's JubJub and secp256k1 devices, which hold their secret in a private field and give it out only to the store that keeps it. A phone or passkey device would be another implementation |
| **Grantee** | The agent's grant key: its public key, and the authorisation it signs for a spend | The SDK's JubJub and secp256k1 grantees, which hold their secret the same way |
| **Owner store** | What the owner must remember between calls: the account's address, its boot salt, its encryption secrets (current, pending, retired), the change coins awaiting an inbox entry, the roster of issued grants and a rotation still owed. Read whole and written whole, atomically; it also says when the records were last written, and sets aside the records of a deploy that never landed | The SDK's directory store, which reads and writes the layout every account so far was made with (`owner.json` and `roster.json`), so accounts made by `mn` open unchanged; a test reads the records an `mn` 0.6.0-rc.10 deploy left. It replaces each file durably, and every file is readable by its owner alone. `mn grant` keeps a sealed owner store of its own |
| **Device keys** | Where an owner device's secret is kept, before any record names it; never replaced once kept | The SDK's directory device keys, which keep it in `owner.json` beside the records, as every account so far has it |
| **Agent store** | Per grant incarnation, the running spend and the spends submitted but not settled; the owner's responses that arrived off chain | The application's own |
| **Response courier** | Carries the owner's sealed responses, and each re-seal after a rotation, to an agent off chain (a link, a QR code, a file) | The application's own, or none: an issue also returns the response, which the application can show as a link |
| **Private-state location** | Where midnight-js keeps a party's private state (the coin store the witness reads, the maintenance authority's key): a database (an absolute path on Node), a store name, and the store's password, which midnight-js holds to its strength policy | Always named by the application. An application that opens stores made with the password the package once published passes that password, which is public, so those stores stay readable; a new store gets a secret one. `changePrivateStatePassword` (owner entry point) moves a store to a new password |
| **Artefact source** | Where the proving keys are read from: an absolute directory laid out as the compiler writes it, or the SDK's cache, which fetches each file when first needed and keeps it only if it matches the build's manifest; in a page, keys fetched over HTTP (`fetchedKeys`) | All are the SDK's; the application names which, and where |
| **Clock** | The time, where the SDK judges time off chain | The system clock by default |
| **Progress listener** | Receives the SDK's progress as events: each on-chain step once it has landed, with its duration and why it ran; a re-seal; a grant found that the roster cannot reach; coins re-encrypted; what an interrupted run left and how it was finished; a proving key fetched; the deploy's waves | The application shows them or not; `describeProgress` gives the SDK's own wording |

The owner store and the device keys hold secrets, and the agent store a running figure the protocol depends on. The SDK's rule for all three is the same: a record is written before the step it records is submitted, so an interruption leaves nothing the next run cannot finish. The SDK makes the writes in that order; the store only has to write atomically.

### Against Passport's proposed seams

Passport's SDK is a design. Its proposed seams line up with these ports, so convergence is a matter of bytes, not of structure:

| Passport's seam | Here |
|---|---|
| Signer / custody (a `KeyProvider`: scheme, envelope, public key, sign) | Owner device; grantee |
| Prover | The context's proof server |
| Fee / DUST sponsorship | Fee wallet |
| Storage / sync | Owner store, device keys, agent store, private-state location |
| Indexer / view key | The network's indexer, and the reader |
| The registry of contract builds it detects and binds | No registry: two builds of the contract (`Account`, `AccountStagenet`), and the one that matches the installed compact-runtime is loaded |

## The entry points

Each is a module of its own (`src/entry/`) in the package's exports; nothing else is exported, and a test (`test/exports.test.ts`) holds the exports and the build to that list. There are twelve.

| Entry point | For | Offers |
|---|---|---|
| **context** | everyone | The networks the SDK knows, the network an application names, the context, the clock, and the progress events with their wording |
| **reader** | anyone | An account's public state, its block time and verifier keys; a grant's standing for its grantee, and the grantee's grants found by slot; coin commitments and a transaction's outputs; a paid coin for an x402 payment. It takes the network alone: no wallet, no artefacts |
| **owner** | the account's owner | Deploy (in waves, with the remaining verifier keys inserted and the maintenance authority retired, resumable); the owner's session over a fee wallet and the owner's device; adding, joining and removing owner devices; issue a grant from a request (validated, rotate-before-share, sealed to the mailbox and the courier); revoke one, several or all, with the rotation they owe; the grants spent to their cap; withdrawals, a composed payment to a contract; the owner's view; the private-state password change; the owner store, the device keys and their directory implementations |
| **agent** | a grantee | The grant request for a slot; the session on its grant: the coins it may spend, a payment to a coin key, a payment to a contract with the payee's claim, a payment proved now and submitted later; the grantee keys |
| **browser** | an owner app in a page, or anywhere without Node | The context over keys the page supplies, the owner's session and devices, issuing and revoking grants, the owner's view, a fee wallet over a DApp connector, and the reader; no Node module (`test/browser.test.ts`). The deploy, the directory store and the artefact cache are not in it |
| **deposit** | anyone | A shielded deposit into an account, sealed to its encryption key |
| **artefacts** | anyone who proves | The build's id, its release, and the checked cache |
| **connector** | an application whose wallet is behind the DApp connector | A fee wallet over the connector's three calls |
| **addresses** | anyone | Shielded addresses as wallets write them, for one network |
| **errors** | everyone | The failures an application can tell apart, below |
| **testing** | an application with stores of its own | The suites every owner store and agent store must pass |
| **contract** | an application that names the contract | The compiled contract, its circuits, the ledger's types, the build this install loads and where it is, read-only |

## The failures

The SDK raises these from its calls; an application tells them apart by class and never matches text.

| Failure | When |
|---|---|
| `AccountRefusalError` | The account's own checks refused a call, named by the contract's assertion exactly as `Account.compact` states it. Recognised only in compact-runtime's own error for exactly one of the contract's assertions; it fails before a proof exists, so nothing was sent |
| `NodeRefusalError` | The node refused a transaction at admission, by its code (231 is the ledger's time-to-dismiss bound) |
| `ArtefactFetchError` | A proving key could not be fetched into the cache, or was not this build's |
| `CallerPinUnsupportedError` | A grant that pins a calling contract, asked of a build with no caller pin (the stagenet build); refused before any transaction |
| `NetworkConflictError` | A second network in one process |
| `NetworkBuildMismatchError` | A known network the build this install loads does not run |
| `UnknownNetworkError` | A network name the SDK's list does not hold |
| `AccountOnRecordError` | A deploy into a store that already holds an account |
| `DeployInFlightError` | A deploy whose records name an account that may still land |
| `UnknownRecordAgeError` | A store that cannot say when it wrote records whose account is not on chain |
| `DeviceAlreadyKeptError` | Device keys asked to keep a second device |
| `RunningSpendMismatchError` | The agent's store and the record's spent commitment disagree; the figure is a property, never part of the message |

Not built yet, and so not offered: a wallet short of funds, and a network that cannot be reached, are raised as midnight-js and the wallet SDK raise them. Endpoints in any message the SDK raises drop their credentials, query and fragment, and a malformed secret is never repeated in a refusal.

## What is not in the package

This repository holds the library and the SDK. Applications, such as `mn grant` in [midnight-cli](https://github.com/kuiralabs/midnight-cli), supply the rest: their wallets, their stores, their command lines and the networks they run on.

## How the rules are kept

- A test (`test/rules.test.ts`) parses every SDK module and fails on a read of the environment or any other use of `process` but its id, console output, the system clock outside the default clock (and the stores' test suite), the network id set outside the context, a file written outside the artefact cache and the directory store, or an import of anything but the SDK's own modules, its compiled contract and its dependencies (an import of the package itself, or of testkit-js, is refused).
- The owner store and the agent store each have a suite (the `testing` entry point) that any implementation must pass. The SDK's directory store runs the owner-store suite, and so does `mn grant`'s sealed owner store.
- A test (`test/exports.test.ts`) holds the package's exports, the entry modules and the build's list to one another.
