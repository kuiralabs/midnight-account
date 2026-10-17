# @kuiralabs/midnight-account

A runtime-free client library for Midnight's account contract, written from the text of MIP-0012 (custody), MIP-0013 (device authorisation) and Midnight Passport's signature-schemes and scoped-grants drafts, never from Passport's code.

It holds:
- `crypto/`: bytes, curves, JubJub, wire forms, and the v1 (Schnorr) and k1 (ECDSA) signatures
- `account/`: the MIP-0013 device recipes
- `grants/`: the grants draft's recipes, the k1 envelope, key validation and `client_id` normalisation, the GrantViewSeal, the grant mailbox, and grant requests as links

Its one runtime dependency is `@noble/curves`. The ledger-9 code that runs the contract on chain is `@kuiralabs/midnight-account-chain`.
