# The agent connector: plan

Midnight's counterpart to `arc-mandate`: an agent that spends from its
owner's account, inside limits the chain enforces, through a connector any
MCP client installs with one command.

The background research (what `mn`, Kuira and `arc-mandate` can and can't do
today) is summarised at the end.

## Decided

1. **The package.**
   - Its name is `@kuiralabs/midnight-mandate`, a separate package beside
     `@kuiralabs/arc-mandate`, not part of `mn`.
   - It lives in a repository of its own, as `arc-mandate` does, and depends
     on this repository's library.
   - It keeps Arc's tool names (`get_pairing_address`, `check_allowance`,
     `pay`) and the shape of Arc's MCP instructions, so an agent works the
     same way on both chains. Arc ships no separate skill: its guidance is
     the instructions every MCP client receives.
   - It installs with `npx` and `claude mcp add`, like Arc.
2. **Fees.** The connector holds only grant keys, never Night. Once `mn` is
   on ledger 9 (in progress in another session, on a branch to be shared),
   the connector balances and submits through `mn serve`, over
   `midnight-wallet-connector`. Until then it uses a fee wallet of its own.
3. **Pairing and the return channel.**
   - **Agent to owner:** a QR code and a link carrying the grant request,
     as in Arc.
   - **Owner to agent:** the chain is the mailbox. The owner writes the
     grant's private material into the account's own inbox, sealed to the
     agent's read key. That material is the scope's salt and terms, and the
     viewing capability.
   - **Finding its grant:** the agent computes its grant id from its own
     key, sees the record appear, and finds its sealed response by walking
     the inbox with its read key. No relay, no events, one scan.
   - **Re-seals:** after every rotation they arrive the same way, so
     agents never need reconnecting by hand.
   - **Fallback:** when the owner's app can't write to chain, a QR code or
     link carries the response back instead.
4. **The owner's front doors, in order.**
   1. **Now:** this repository's owner flow, as a small CLI: issue,
      revoke, revoke-all, list.
   2. **After the `mn` migration:** `mn grant` commands. `mn` gains an
      owner device key of its own, a dedicated secp256k1 key from its seed
      on the k1 arm. It does not reuse the Night key.
   3. **The demo's final form:** a phone owner app, as Arc has. Scan the
      agent's code, set limits, approve with a passkey. It is Kuira Android
      once Kuira is on ledger 9, or a web app built on this stack.

## Goals for the mailbox

- **Readable by the agent alone.** The response is sealed to the agent's
  read key, and needs nothing but the account address and the agent's own
  keys to find.
- **Verified, never trusted.** Anyone can append to an inbox through a
  deposit, so the agent checks everything it reads against chain:
  - the record's commitments must open with the salt and terms it was sent;
  - the delivered secret must be the account's current `enc_key`.
  A forged response is noise, as a forged deposit entry is today.
- **Harmless to every other reader.** The owner's coin walk and every other
  delegate skip the entries they can't open, as they already do.
- **Costs stated.** One or two extra transactions per issuance and per
  re-seal. Observers learn that an entry was written, and when, but nothing
  of its content.
- **Proposed upstream.** It goes beyond the grants draft, so it becomes a
  proposal to Passport once it has run on chain.

## Order of work

1. **The mailbox,** in this repository: the sealed response, writing it,
   finding and verifying it. Run on chain.
2. **The owner CLI.**
3. **The connector:** pairing by QR code and link, the mailbox, and the
   Arc-shaped tools. Its own fee wallet until `mn` on ledger 9 arrives.
4. **`mn grant`,** once the migration branch is shared.
5. **The phone owner app.**

## Progress

- **Step 1, the mailbox.** Done, and run on chain:
  - An agent learned its grant from chain alone, and paid under it.
  - Re-seals arrived through the mailbox.
  - The owner's coin walk skipped every mailbox entry.
  - It is drafted as a proposal to Passport
    (`findings/passport-grant-mailbox-proposal.md`).
- **Step 2, the owner CLI.** Done (`chain/cli/owner.ts`): status, grants,
  issue from a request link, revoke, revoke-all. Run end to end on chain.
- **Learned on the way.** A rotation re-seals every live read grant,
  including grants already spent to their cap. Revoking such grants keeps
  rotations cheap.
  - **Done:** `grants` marks the grants spent to their cap. The owner can
    tell exactly, because it holds each grant's salt and checks the record's
    spent commitment at the cap.
  - **Done:** `revoke-exhausted` revokes them together, with one rotation.
    A read-only grant never counts as spent to its cap, since it was never
    meant to pay.
  - **Expired grants** are not re-sealed at all, so they cost nothing.
- **Step 3, the connector,** in a repository of its own, `midnight-mandate`.
  Decided:
  - **Dependencies.** Arc's connector set (MCP SDK, zod, qrcode-terminal),
    and the Midnight stack midnight-bench already pins, reached through
    midnight-bench.
  - **Linking.** midnight-bench is two packages, linked with local `file:`
    dependencies until they are published:
    - `@kuiralabs/midnight-account`: the runtime-free library, whose only
      runtime dependency is `@noble/curves`.
    - `@kuiralabs/midnight-account-chain`: the ledger-9 chain code, with the
      compiled contract's JavaScript but no proving keys.

    Both build to JavaScript and stay `private` until you publish them. The
    chain package carries only what a client builds on: the reader, the
    connection and composition code, with the proving keys' location passed
    in, on the local network for now. The owner session, the roster and the bench's own agent stay tools
    of the repository. Publishing replaces the chain package's local link to
    the library with a version range.
  - **Proving keys** are fetched once, verified against the pinned build
    and the verifier keys on chain, and cached. A JubJub agent's coin-key
    payment needs one 94 MB key.
  - **Fees wait for `mn` on ledger 9.** The first version pairs and reads
    the allowance, neither of which costs a fee. `pay` comes with the `mn`
    branch.
  - **The account.** A grant id is bound to the owner's account, so the
    agent is told the account once, at pairing. Arc's agent instead finds
    its grant through an event, by its own address.
  - **Instructions aligned with Arc's.** The same five-step path, in the
    owner CLI's words, and the same rules for checking, naming the account,
    refusals and cost. A test keeps every tool and owner command they name
    real.
  - **First version done and run end to end through MCP.**
    - `get_pairing_address`, `check_allowance`, and `receive_grant` for the
      owner's fallback link.
    - Requests may name no payee: any shielded coin key, the draft's
      recipient kind 0.
    - The agent stores no slot. It finds its grant by reading its own slots
      on chain.
    - Its keys are created once, and kept per account.
    - Expiry is judged by block time.
  - **Proving artifacts done.** `npm run artifacts` fetches them ahead of
    the first payment from `MIDNIGHT_MANDATE_ARTIFACTS` (a URL or an
    absolute directory); `pay` will run the same check when it comes. Every
    file must match the pinned build's manifest, the pin must be the build
    the chain package carries, and every verifier key must match the one on
    chain. midnight-js's own artifact provider reads the cache.
    - **Hosting is still the user's decision.** The host must serve
      compactc's layout, a `keys/` and a `zkir/` path under one base URL; a
      static host or a bucket does, and so does a URL signed for that whole
      prefix. A URL signed per object does not, and neither does a GitHub
      release as it stands: its assets are one flat list.

## Background

- **This repository (ledger 9).** The whole grant path runs end to end on a
  local network:
  - **Owner:** issue, rotate before share, re-seal, revoke and revoke-all,
    on both device arms.
  - **Agent:** the inbox walk under the delegated view, and payments to a
    coin key or to a contract.
- **`mn` (0.5.2).**
  - **Today.** A full wallet with an MCP server: consent tokens, skill docs,
    a JSON output contract, stable exit codes. It is on ledger 8, with no
    library exports or plugin hook.
  - **Its connector client.** `midnight-wallet-connector` has no
    dependencies and doesn't depend on the ledger version.
- **`arc-mandate`.**
  - **Tools.** Five: pairing, allowance, pay, buy and top-up.
  - **Pairing.** The pairing code rides in the grant's tag, so the agent
    finds its grant from an event.
  - **Fees.** A paymaster pays them.
- **Kuira.**
  - Android has the right ingredients for an owner device: a secp256k1
    access key authorised by a passkey with scopes and an expiry.
  - Both SDKs are on ledger 8, sign BIP-340 only, and can't make shielded
    contract calls yet.
