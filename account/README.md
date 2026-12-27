# @kuiralabs/midnight-account

A client library for Midnight's account contract that needs no Midnight runtime, written from the text of MIP-0012 (native asset custody), MIP-0013 (account authorisation), MIP-0030 (ECDSA authorisation) and MIP-0033 (scoped grants), never from Midnight Passport's code. Experimental and not audited: it has run on a local ledger-9 network, and an earlier build on stagenet, not on Preview, Preprod or Mainnet.

It holds:
- `crypto/`: bytes, curves, JubJub, wire forms, the v1 (Schnorr over JubJub) and k1 (ECDSA over secp256k1) signatures, X25519, and the sealing suite every sealed form shares
- `account/`: the MIP-0012 and MIP-0013 byte recipes (device entries, boot commitments, challenges) and the inbox entry that lets the account's key holder find every coin from chain data
- `grants/`: MIP-0033's recipes, the k1 envelope, grantee key validation, `client_id` normalisation, issuance, the GrantViewSeal, the grant and owner-device mailboxes, device codes, and grant requests and responses as links
- `x402/`: an agent's authorisation of an x402 payment made from its grant

Its runtime dependencies are `@noble/ciphers`, `@noble/curves` and `@noble/hashes`. The ledger-9 code that runs the contract on chain is `@kuiralabs/midnight-account-chain`. Source: https://github.com/kuiralabs/midnight-account
