# Proposal: the grant mailbox, a response channel that is the account itself

**For:** the Midnight Passport authors
**Texts:** the scoped-grants draft at `55aa2876`, sections 8 and 9.6

## The gap

Section 9.6 returns the grant to the grantee in a response: the scope, its
salt and the sealed view. It leaves the channel open. For a browser grantee
that's a redirect. For an agent, a headless program, there is no redirect:
- **The phone can't reach the agent.** The owner approves on a phone, and a
  phone can't easily show something to a process on a laptop.
- **Arc avoids the problem by reading an event.** There the pairing code
  rides in the grant's tag, and the agent finds its grant from an indexed
  event. Midnight can't do that: the grantee needs private material (the
  salt and the account secret) that no public event can carry.
- **Re-seals have the same problem.** Every rotation must re-seal the new
  secret to every live read grant (section 8 item 2). Without a channel to
  the agent, each rotation means reconnecting it by hand.

## The proposal

**The owner writes the response into the account's own inbox, sealed to the
grantee's read key.**
1. The owner's device appends the response with the existing gated
   `append_inbox`. No new circuit is needed.
2. The grantee computes its `grant_id` from its own key, origin and slot,
   and sees the record appear.
3. It walks the inbox with its read key and opens its response.
4. It checks every field it read against the record:
   - the salt and object must open `object_commit`;
   - the salt and `rp_id_hash` must open `rp_commit`;
   - the delivered secret must be the account's current `enc_key`;
   - `read_pk_hash` must be the hash of its own read key.

   Everything else in the scope is plaintext in the record.

This is the same discipline section 8 item 4 already asks of every inbox
reader. A forged message, which anyone could write through a deposit, opens
to nothing the record vouches for, and is noise.

Re-seals after a rotation travel the same way, so a grantee recovers from a
rotation by reading the chain, not by reconnecting.

When the owner can't write to chain, the same sealed message is the
off-chain fallback, as a QR code or link: the grant id and the two parts.
Nothing in it is in clear. A draft-style response carries the salt and the
object in clear, so anyone who sees its QR code learns the pinned payee and
can work out how much has been spent. The grantee verifies the fallback
exactly as it verifies a mailbox message.

## The container

A message is two 192-byte inbox entries: one InboxEntry's width each, so
they fit `append_inbox` as it is.
- **Header.** Version `0x02`, suite `0x01`, and a part byte (index and
  count). An InboxEntry is version `0x01`, so every coin reader skips a
  part.
- **Key exchange.** One ephemeral X25519 key per message, the same in both
  parts.
- **Encryption.** HKDF-SHA256 over `X25519(eph, read_pk)`, with info
  `"<tag>:grant:mailbox:v1" || grant_id`. Each part is sealed with
  AES-256-GCM under associated data `version || suite || part || eph_pk ||
  grant_id || account`.
- **The plaintext,** 258 bytes across the two parts: `scope_salt`, the
  object (`color`, `recipient_kind`, `recipient`, `max_coin_value`),
  `rp_id_hash`, and the account encryption secret, zero-padded.

I used the tag prefix `kuiralabs`, so as not to claim the draft's
`midnight:account:grant:` namespace. If the draft adopts the container, the
tag should become the draft's.

## Measured on chain

Measured on a ledger-9 localnet: node 2.1.0-rc.2, with my independent
implementation of the account contract.
- **Cost.** Each message is two `append_inbox` transactions, about 48 s
  together on this localnet.
- **Issuance.** A grant issued with three other live read grants took one
  rotation, three re-seals and the new grant's own message: four messages,
  eight appends.
- **Read from chain alone.** An agent that ignored every off-chain file
  learned its new grant from the mailbox and paid under it.
- **Re-seals arrive.** An older grant's re-seal after that rotation also
  arrived through the mailbox.
- **Other readers.** The owner's coin walk skipped every mailbox entry.

## Costs

- **Transactions.** Two inbox appends per message. Every rotation re-seals
  every live read grant, so the cost grows with the number of read grants.
  That growth is the draft's own section 8 cost; the mailbox only makes it
  visible on chain.
- **Metadata.** The content stays private, but not the fact or the shape of
  delivery:
  - Both parts of a message carry the same ephemeral key in clear, so they
    are linkable to each other.
  - They arrive through `append_inbox`, an owner-gated circuit, not a
    deposit.
  - Messages land right after an `issue_grant` or a rotation, so timing ties
    each one to its record.
  - The number of messages per rotation shows how many read grants are
    live.

  What stays hidden is which grantee a message is for, and everything in
  it.
- **Inbox growth.** The inbox is append-only, so messages accumulate. The
  grantee reads the newest message that verifies.

## Questions

1. Would the draft take the mailbox as an option for section 9.6, beside
   redirects, for grantees that can't receive one?
2. Should the response carry anything more, for instance the slot or the
   issuance's `issued_at`, so a grantee can tell incarnations apart without
   reading the record first?
