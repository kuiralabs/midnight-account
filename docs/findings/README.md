# Findings

Drafts for review before they go anywhere. Each is written to stand on its
own for the team it's addressed to, and every claim in it was reproduced in
this repository, in the simulator or on the local ledger-9 network.

| Document | For | What |
|---|---|---|
| [passport-second-implementation.md](passport-second-implementation.md) | Midnight Passport | What a second implementation of MIP-0012, MIP-0013, the schemes draft and the grants draft confirms, and nine places where the texts disagree or leave a gap |
| [midnight-js-zkir-v3-verifier-key-insert.md](midnight-js-zkir-v3-verifier-key-insert.md) | midnight-js | Maintenance inserts wrap ZKIR v3 keys at the wrong operation version, so a large ZKIR v3 contract can't be completed |
| [midnight-js-compose-two-contracts.md](midnight-js-compose-two-contracts.md) | midnight-js | No way to compose a contract's payment to another contract with the payee's claim |
| [compact-zkir-v3-checkpoint.md](compact-zkir-v3-checkpoint.md) | Compact | `kernel.checkpoint()` is an internal error under `--feature-zkir-v3` |
| [node-time-to-dismiss-unshielded-deposit.md](node-time-to-dismiss-unshielded-deposit.md) | node and ledger | A plain unshielded deposit is 21 µs over its time-to-dismiss bound under the shipped cost model, which is about twice `initialParameters()` |
| [passport-grant-mailbox-proposal.md](passport-grant-mailbox-proposal.md) | Midnight Passport | A proposal: deliver the grant response, and every re-seal, through the account's own inbox, sealed to the grantee's read key |
