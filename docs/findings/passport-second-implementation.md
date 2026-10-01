# A second implementation of the account and grant drafts

**For:** the Midnight Passport authors
**Texts:** MIP-0012 (native asset custody) and MIP-0013 (account authorisation); from the Passport repository at `55aa2876`, the signature-schemes draft and the scoped-grants draft (`docs/mps-mip/mips/mip-xxxx-scoped-grants.md`)

## What I built

I implemented the four texts a second time, working only from the text and
never from Passport's code:
- **The account contract.** All 30 circuits: custody, both owner-device
  arms (JubJub `v1` and secp256k1 `k1`), and the grant lifecycle with its
  six grant twins.
- **The client side, in TypeScript.** The byte recipes, the JubJub Schnorr
  signer with grinding, the k1 envelopes, the InboxEntry and the
  GrantViewSeal.
- **An on-chain run.** The contract runs on a local ledger-9 network: node
  2.1.0-rc.2, proof server 9.0.0-rc.8, and an indexer built from main.

Your published values served only as expected results, never as inputs.

## What agrees

- **Vectors.** All 34 grant preimages and digests match byte for byte, on
  both key types, three ways: my TypeScript, my compiled circuits, and your
  vectors. All three pinned signatures verify, and my grinder finds your
  grind nonce, 17, on its own.
- **Circuit sizes.**
  - **JubJub arm.** The device-gated circuits are about 1,300 rows under
    your table, except `add_device`: I also check the new key's prime-order
    subgroup there. The grant twins are all under, and
    `withdraw_shielded_with_grant_jubjub` is k=16 against your 17.
  - **k1 arm.** The device-gated circuits are within a few thousand rows of
    yours, some above and some below. The grant twins are about 3,500 rows
    over, at the same k.
- **Deployment (section 6.7).** The full roster's keys, 73,806 bytes, are
  refused as one deploy. They deploy in waves, packed to your 25,000-byte
  budget, and the last update retires the maintenance authority.
- **The change coin (section 6.5).** I predicted it from `nonce_evolve/2` and
  sealed it before proving. Every change the chain created matched, as your
  ten of ten did.
- **Read delegation (section 8).** Rotate before share, the re-seal to the
  other live read grants, and GrantViewSeal v1 all work on chain. An agent
  pays a merchant from its own wallet with only the delegated secret.
- **On chain, beyond the simulator.**
  - Both owner-device arms: a k1-born account and a JubJub-born one.
  - Both grantee arms.
  - Revocation, and revoke-all.
  - The contract twins, composed with the payee's claim.
  - A revocation landing while a spend is in flight. The node refuses the
    proved spend on the record's `active` read.
- **Admission expiry (section 6.2, step 3).** A spend proved while the grant
  is live and submitted after `expires_at` is refused from the mempool, with
  custom error 104: `mismatch between expected (<[01]: b1>) and actual
  (<[-]: b1>) read`. The same spend held just as long but submitted before
  expiry lands.
- **Small-order JubJub keys.** On the grantee arm only the identity reaches
  the cofactor check, as section 3.3 says.

## Where the texts disagree or leave a gap

### 1. The k1 device and boot tags

The signature-schemes draft, section 1.1, registers
`midnight:account:{auth,device,boot}:k1:v1`. The grants draft, section 14,
says:

> the `k1` auth family stayed at `:k1:v1` when the device and boot families
> moved to `:k1:v2`; verified against the reference before publication

No text gives the `:k1:v2` construction or says why it changed. Built from
the schemes draft, my k1 device entries and boot commitments use
`device:k1:v1` and `boot:k1:v1`, so they won't match your reference. The
published vectors cover no device or boot values, so nothing catches the
difference.

**I'd suggest** updating the schemes draft to the tags the reference uses,
with the construction, and adding a k1 device-entry vector and a k1
boot-commitment vector.

### 2. Envelope 1 depends on wallets returning ECDSA

The grants draft defines `envelope_digest(1, h) = H("midnight_signed_message:32:" || h)`,
"the 27-byte mandatory prefix of the dApp connector's `signData` surface".
It names `ecdsa_secp256k1_sha256` as the scheme (section 3.4), and section
9.2 obtains `key_signature` "through the connector's `signData`".

MIP-0003 (Accepted) lets the wallet choose the scheme. It extends
`signData`'s result with an optional `scheme` whose default is
`schnorr_bip340`. The two wallets I could read today don't produce an
envelope-1 signature:
- **midnight-wallet-cli** (`src/lib/dapp-connector.ts`) signs the decoded
  payload with the Night key, BIP-340, and adds no prefix.
- **The Kuira Android connector** returns a signature without a `scheme`,
  that is BIP-340.

Envelope-1 grantees are read-only (R18), so this doesn't touch spending.
It does touch everything envelope 1 is for: a wallet grantee's request
`key_signature` and its read-only grant. Those rely on a connector
behaviour that no wallet I checked has yet.

**I'd suggest** stating the dependency: the wallet must return
`scheme: "ecdsa_secp256k1_sha256"` over the prefixed message, and a
`schnorr_bip340` result must be refused.

### 3. The two k1 arms verify different digests, and nothing says why

- **Owner-device arm.** It treats the challenge `h` itself as the ECDSA
  digest (schemes draft section 2.2; `secp256k1EcdsaVerify` "accepts a
  pre-hashed 32-byte digest").
- **Grant arm.** It verifies over `envelope_digest(e, h)`, which hashes
  again.

Envelope 0 is ordinary ECDSA-SHA256 over the message `h`, which any standard
signer produces. The device arm's form is a raw-digest signature, which no
message-signing API produces. A wallet can only be a k1 owner device if it
can sign a digest it did not hash.

That matters for mobile: the Kuira SDK's secp256k1 access key would need a
new raw-digest primitive to act as a k1 owner device.

**I'd suggest** stating the difference, and why the device arm doesn't use
envelope 0's form.

### 4. AUTH-8 classes every inbox append as permissionless

MIP-0013 AUTH-8 reads: "Permissionless operations (deposits, inbox appends)
do not read or advance `auth_nonce`." But there are three kinds of append:
- **Inside `deposit_shielded`.** Ungated, and it must stay so (MIP-0012
  section 6.2).
- **A gated `append_inbox`.** MIP-0012 allows this, and your reference
  builds it as `append_inbox_with_jubjub` and `append_inbox_with_k256`. It
  does advance `auth_nonce`.
- **The grant twins' change append.** It is neither permissionless nor
  device-gated, and doesn't touch `auth_nonce` (GR-12).

The grants draft's compatibility section says AUTH-8 holds as written.

**I'd suggest** "deposits and ungated appends" in AUTH-8.

### 5. `issue_grant` binds a digest where MIP-0013 asks for the argument list

MIP-0013 section 5.1 says `...args` is "the gated circuit's full argument
list… in declaration order", and "The preimage MUST include every element
above" (AUTH-3). `issue_grant` takes the grant id and 16 plaintext scope
fields. Its device challenge binds `[grant_id, scope_digest]`, under the
existing device tag family (grants draft section 4.5, "AUTH-3 by collision
resistance").

The argument is sound. But MIP-0013's R9 places a "digest-carrying design
under a successor scheme", and the grants draft's erratum amends AUTH-1, 2
and 9, not AUTH-3.

**I'd suggest** either an erratum to MIP-0013 section 5.1 that admits a
digest of the arguments, or a tag family of its own for digest-bound
challenges.

### 6. A deposit invalidates every proof in flight

MIP-0012 has deposits increment `round`, and every gated call and grant
spend also increments it. `round` is a `Uint<64>` updated as
`round = round + 1`, so each such call reads it. The transcript pins that
read, so a deposit landing between proving and admission makes the node
refuse the proved call. I measured this on chain:
1. I proved a grant spend.
2. A deposit landed.
3. I submitted the spend.

The node refused it from the mempool with `mismatch between expected
(<[15]: b8>) and actual (<[16]: b8>) read`: `round` was 21 when proved and
22 at admission. The record's nonce and the coin were untouched.

The signature survives, but the proof doesn't. Anyone who can deposit can
make a busy account re-prove. The grants draft's testing item 3 says a
deposit "does not invalidate the grantee's call". Its status note reports
the signature made before the deposit landing, not the transaction proved
before it. MIP-0013's AUTH-8 promises that a deposit "cannot invalidate a
pending authorisation". That holds for the signature. Nothing in the texts
says what happens to a proof in flight.

**I'd suggest** saying so in MIP-0012's rationale. Alternatively, drop the
read, for example with a `Counter`, if nothing needs `round`'s value inside
the same call.

### 7. The network identifier on device challenges

MIP-0013 says challenges "SHOULD additionally bind a network identifier"
where deployments may exist on more than one network, and the schemes draft
inherits this. The grants draft's R15 argues that grant challenges don't
need one, because independent deployments already differ by address. It
doesn't say whether the SHOULD still applies to device challenges. I bind
none, so that your vectors still match.

**I'd suggest** a sentence in MIP-0013, or in the schemes draft, saying the
address argument covers device challenges too.

### 8. A pinned shielded recipient needs an encryption key that nothing carries

With `recipient_kind` 2, the grant pins a `ZswapCoinPublicKey`: the
request's `recipient` is `{"kind": "zswap", "value": "<64 hex>"}`. Paying
it needs more than the coin key. The output has to be encrypted to the
recipient's encryption public key, so the recipient's wallet can find the
coin. midnight-js refuses to build the output without it:

```
Unable to resolve encryption public key for recipient <coin key>. Provide a mapping via the encryptionPublicKeyResolver.
```

Neither the request nor the response carries that key. Unknown request
members are `invalid_request`, so a client can't add it either. My agent
gets the merchant's full shielded address out of band.

**I'd suggest** letting the request carry the recipient's encryption key
beside the pinned coin key, or naming the full shielded address as the
recipient's wire form, while the scope keeps pinning only the coin key.

### 9. Composing a contract payment: the claim must sit in the twin's own section

Section 6.5 says the sent coin's nonce is predictable, "which is the pair a
composing client needs to build the payee's claim in the same transaction".
That held. Building the claim so the ledger accepts it took one more step,
which the draft doesn't mention.

The ledger pairs each coin a contract receives with that contract's claim
in the same segment:
- A guaranteed transcript counts as segment 0, and a fallible one as its
  intent's segment.
- `partitionTranscripts` places each call against the time-to-dismiss
  budget. Under the node's shipped cost model, a grant twin lands entirely
  in the fallible section, while the payee's small `deposit_shielded` lands
  guaranteed.

Built separately and merged, the two refuse as malformed
(`EffectsCheck(CommitmentsNeqClaimedShieldedReceives)`). The claim has to
be placed in the twin's own intent, in the section the twin's transcript
landed in. With that, an agent's `withdraw_shielded_to_contract_with_grant_jubjub`
and the payee's claim land in one transaction, and the payee's own inbox
walk finds the coin.

**I'd suggest** saying so in section 6.5, since every composing client
meets it.

## How I checked

Every claim above has a reproduction in my repository: a test in the
simulator, or a script against the local network. Everything else was
checked against the texts at `55aa2876`, and against MIP-0003 and MIP-0012
as merged. I checked three further candidates and withdrew them, because
the texts already answer them: the k1 digest range, the change-nonce
derivation, and where small-order JubJub keys are refused.
