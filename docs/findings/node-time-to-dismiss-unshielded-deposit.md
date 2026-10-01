# A plain unshielded deposit exceeds the time-to-dismiss bound

**For:** the Midnight node and ledger (the fee rule and the shipped cost model)
**Versions:** node 2.1.0-rc.2 (dev preset), ledger 9.1.0.0-rc.5 (`@midnightntwrk/ledger-v9` 1.0.0-rc.5), midnight-js 5.0.0-rc.1, wallet SDK 2.0.0-rc.0

## Summary

A contract call that takes Night into the contract is refused by the node
with `Custom error: 231`, `FeeCalculationError::OutsideTimeToDismiss`. The
call is `receiveUnshielded`, one `Map` read-and-write, and one counter
increment. It exceeds its allowance by 21 µs out of 16 ms.

The same transaction passes the same check under
`LedgerParameters.initialParameters()`. A client that checks cost against the
ledger package's initial parameters gets a different answer from the node.

## Measured

This is the transaction midnight-js builds for the call, proven, then
balanced by the wallet SDK: 8,204 bytes serialized, 8,136 bytes of block
usage. I asked the ledger for its cost under both parameter sets:

| Parameters | Compute time | Time to dismiss enforced |
|---|---|---|
| `initialParameters()` | 15.666 ms | accepted |
| the chain's, from the indexer's `block.ledgerParameters` | 16.293 ms | refused |

The refusal reads: `exceeded the maximum time to dismiss for transaction
size; this transaction would take 16.293ms to dismiss, but given its size of
8136 bytes, it may take at most 16.272ms`.

The bound is `max(time_to_dismiss_per_byte × size, min_time_to_dismiss)`. The
chain's values are `time_to_dismiss_per_byte` = 2 µs and
`min_time_to_dismiss` = 15 ms, so the bound is 2 µs × 8,136 = 16.272 ms.

## Why the two answers differ

The chain's runtime cost model is not the one in `initialParameters()`. Every
operation costs roughly twice as much. For example:

| Operation | `initialParameters()` | chain |
|---|---|---|
| `noop_constant` | 58.049 ns | 103.089 ns |
| `lt` | 1.005 µs | 2.294 µs |
| `type_cell` | 757.159 ns | 1.749 µs |
| `new_map` | 978.652 ns | 2.908 µs |

The chain's model comes from `res/<network>/ledger-parameters-config.json` in
the node repository. At `node-2.1.0-rc.2`, the dev, local, preview, preprod,
qanet and mainnet configs all carry the same values (`noop_constant` 103089,
`lt` 2294435, `time_to_dismiss_per_byte` 2000000). Only the fee adjustment
factors drift from block to block. The cost model and the dismiss parameters
stay fixed.

## Reproduce

1. Deploy a contract with a circuit that does
   `receiveUnshielded(color, amount)`, adds `amount` to one
   `Map<Bytes<32>, Uint<128>>` entry, and increments a `Uint<64>` field.
   Mine is `deposit_unshielded`.
2. Call it with midnight-js 5.0.0-rc.1 through the wallet SDK 2.0.0-rc.0 on a
   ledger-9 dev node. Submission fails with `1010: Invalid Transaction:
   Custom error: 231`.
3. To see the numbers without submitting: build the call with
   `createUnprovenCallTx`, prove it, and balance it. Then call
   `tx.cost(params, true)` under `LedgerParameters.initialParameters()` and
   under `LedgerParameters.deserialize(<indexer block.ledgerParameters>)`.

## Impact

Taking Night into a contract is one of the most basic operations a custody
contract has, and it fails by a hair's breadth. Because the bound scales with
size, a larger transaction of the same shape would get more allowance. I
didn't try padding, and wouldn't recommend it.

A contract can't work around this by moving work into a fallible segment when
it is built with ZKIR v3, because `kernel.checkpoint()` isn't implemented
there (reported separately to Compact).

## Questions

- Is the shipped cost model intended to be about twice
  `initialParameters()`? If so, should `initialParameters()` in the ledger
  package track it, so that clients see what the node will enforce?
- Is a 2 µs-per-byte allowance meant to admit a single contract call with one
  unshielded receive? If it is, either the allowance or the charged cost for
  this shape is off.
