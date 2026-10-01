# midnight-js cannot compose calls to two contracts in one transaction

**For:** midnight-js
**Versions:** midnight-js 5.0.0-rc.1 (`@midnight-ntwrk/midnight-js-contracts`), ledger-v9 1.0.0-rc.5, node 2.1.0-rc.2

## Summary

Paying a contract from another contract takes two calls in one transaction:
- the payer's call, which sends the shielded coin;
- the payee's call, which claims it.

The ledger admits a coin to a contract only when that contract's call, in
the same segment, claims it. midnight-js 5 has no way to build this
transaction:
1. **Scoped transactions are single-contract.**
   `withContractScopedTransaction` caches the first call's contract state
   and throws `ScopedTransactionIdentityMismatchError` for a call to any
   other address.
2. **A receive is always built as a deposit.** For a circuit that calls
   `receiveShielded`, `createUnprovenCallTx` adds an output that creates the
   received coin, for the caller's wallet to fund. In a composed payment,
   the payer's send already creates that coin, so the result holds two
   identical outputs.
3. **Each call is partitioned on its own.** A large payer call, such as a
   contract with a signature check and several map writes, lands entirely in
   the fallible section under the node's shipped cost model. A small claim
   lands guaranteed. The ledger pairs coins and claims per segment: a
   guaranteed transcript counts as segment 0, a fallible one as its intent's
   segment. So the two don't match.

Built separately and merged with `Transaction.merge`, the result is refused
from the mempool:

```
Rejected transaction … from mempool: Transaction Error: Malformed(EffectsCheck(CommitmentsNeqClaimedShieldedReceives))
```

## Workaround

I build it by hand from what midnight-js already exposes:
1. **The payer's call.** Build it with `createUnprovenCallTx`. Note which
   section its transcript landed in.
2. **The payee's call.** Build it with `createUnprovenCallTx`, and take its
   `calls[0]`: the partitioned transcript, the private transcript outputs,
   the input and the output.
3. **A new `ContractCallPrototype` for the claim.** Put the payee's
   transcript in the same section as the payer's, with the payee's operation
   and `encodeContractKeyLocation(...)`.
4. **One intent.** Add the claim to the payer's intent with `Intent.addCall`,
   and set the transaction's `intents` to that single intent. Drop the
   payee's intent and offer.
5. **Submit.** Use `submitTx` with both circuit ids.

Both shapes are accepted on a ledger-9 node:
- a guaranteed payer, with its claim guaranteed;
- a fallible payer, with its claim fallible in the payer's segment.

The payee's inbox walk then finds the coin, at the commitment predicted
from the payer's coin.

## Suggested fix

- **A scope over several contracts.** Accept calls to more than one address
  in one scope, partitioning all of them together through the ledger's
  `partitionTranscripts`, which already takes a list of calls.
- **A claim-only receive.** Offer a way to build a receive as a claim only,
  for a coin another call in the same transaction creates, without the
  deposit output.
