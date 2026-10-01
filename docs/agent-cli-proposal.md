# An agent CLI for Midnight grants

A proposal, for review. It is meant to give Midnight what `arc-mandate` gives
Arc: an agent that spends from its owner's account, inside limits the chain
enforces, through a connector any MCP client can install with one command.

## What exists today

- **This repository (ledger 9).** The whole grant path runs end to end on a
  local network, in TypeScript:
  - **Owner:** issue, rotate before share, re-seal, revoke and revoke-all,
    on both device arms.
  - **Agent:** pairing material, the inbox walk under the delegated view,
    and payments to a coin key or to a contract. Every refusal is
    chain-checked.
  It runs on midnight-js 5.0.0-rc.1, wallet SDK 2.0.0-rc.0 and
  compact-runtime 0.20.
- **`midnight-wallet-cli` (`mn`, 0.5.2).**
  - **What it is.** A full wallet, with an MCP server of 31 tools, consent
    tokens for fund-moving calls, skill docs, a JSON output contract and
    stable exit codes.
  - **Its stack.** It is on ledger 8 (midnight-js 4.1.1, runtime 0.16). It
    ships bundles only, with no library exports and no plugin hook.
  - **Its parts.** Its DApp connector client, `midnight-wallet-connector`,
    is a separate package with no dependencies, and it doesn't depend on the
    ledger version. Its `signData` signs BIP-340 with the Night key only.
- **`arc-mandate`.** Five tools: `get_pairing_address`, `check_allowance`,
  `pay`, `buy` and `top_up`. Install is one line,
  `npx -y @kuiralabs/arc-mandate`, and the agent key lives in a 0600 file.
  The pairing code rides in the grant's tag, so the agent finds its grant
  from chain events without a return channel. A paymaster pays the fees, so
  the agent holds no funds.
- **Kuira.**
  - Android has the right ingredients for an owner device: a secp256k1
    access key (role 5), authorised by a passkey with scopes and an expiry.
  - Both SDKs are on ledger 8, sign BIP-340 only, and can't make shielded
    contract calls.
  - iOS is wallet-only.

## Recommendation

**Build the agent side as its own small package and connector, separate
from `mn`.** Reuse `mn`'s conventions now, and its wallet once `mn` is on
ledger 9.

### Why separate

1. **Eras.** The agent needs the ledger-9 stack; `mn` is ledger 8. Carrying
   both eras in `mn` would roughly double a 376 MB install, and would put
   the grant code inside a wallet's tested surface.
2. **Importability.** `mn` exports no library and has no plugin mechanism.
   Joining it would mean forking its dispatcher.
3. **Promotion.** A separate package can be announced and versioned on its
   own, which is what you asked for.
4. **Custody.** A grant agent should hold only grant keys: the grantee key
   and the read key. A wallet's seed and its funds are a different custody
   decision, and keeping them in different programs makes that visible.

### What to reuse from `mn`

- **Now, as design.**
  - The MCP shape: read-only and destructive hints, and consent tokens for
    anything that moves funds.
  - The JSON output contract and the exit-code taxonomy.
  - The skill-doc resources.
  - The per-network endpoint model.
  These are small, and they don't depend on the ledger version.
- **Later, as the fee wallet.** Once `mn` is on ledger 9, the agent can
  balance and submit through `mn serve`, over `midnight-wallet-connector`.
  The agent's grant keys stay in the agent; the fees come from a wallet the
  owner already runs. Until then, the agent needs its own fee wallet, as it
  does in this repository.

### The connector's surface, mirroring Arc

| Arc tool | Midnight meaning |
|---|---|
| `get_pairing_address` | Produce the grant request: grantee key, read key, origin, slot and payee, as a QR code or link the owner's app scans. |
| `check_allowance` | Read the grant record from chain, check the running spend against its commitment, and report cap, spent, remaining and expiry. |
| `pay` | Make a shielded grant spend to the pinned recipient, a coin key or a contract (the contract case is composed with the payee's claim). |
| `buy`, `top_up` | No counterpart yet: Midnight has no x402 rail or metered escrow. |

**Pairing needs no events.** A `grant_id` is derived from the agent's own
key, origin and slot. The agent can compute it and look up its own record,
which is the event-free binding the Midnight-vs-Arc notes call missing.

## Decisions for you

1. **Name and home.** For example `@kuiralabs/midnight-mandate`, next to
   `arc-mandate`.
2. **Fees until a sponsor exists.** Either the agent holds its own small fee
   wallet, as now, or it waits for `mn` on ledger 9 to balance for it.
3. **The response channel.** The owner must hand the agent the scope, its
   salt and the sealed view. Arc needs no return channel, because the agent
   reads everything from events; here the openings are private. The options
   are a QR code or link shown by the owner's app, a relay, or a sealed
   on-chain message, which would go beyond the draft.
4. **The owner's front door, in order.**
   1. This repository's owner flow, as a CLI, now.
   2. `mn grant` commands once `mn` is on ledger 9. That needs either an
      owner device key `mn` can sign with on the k1 arm (raw-digest ECDSA,
      ideally from a dedicated key rather than the Night key), or a JubJub
      signer.
   3. Kuira Android as a k1 owner device. That needs ledger 9, shielded
      contract calls and raw-digest ECDSA in the SDK.
