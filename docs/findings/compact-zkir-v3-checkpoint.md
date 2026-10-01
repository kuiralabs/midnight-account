# `kernel.checkpoint()` is not implemented in the ZKIR v3 backend

**For:** the Compact compiler
**Versions:** Compact 0.34.0 and 0.35.0 (toolchain `compact` 0.5.2), with `--feature-zkir-v3`

## Summary

A circuit that calls `kernel.checkpoint()` compiles under the default ZKIR v2
backend, but the ZKIR v3 backend stops with an internal error. The compiler's
own message asks for the report.

## Reproduce

```compact
pragma language_version >= 0.27;
import CompactStandardLibrary;
export ledger n: Counter;
export circuit f(): [] { n.increment(1); kernel.checkpoint(); n.increment(1); }
```

```
$ compact compile +0.35.0 --skip-zk p.compact out-v2
(succeeds)

$ compact compile +0.35.0 --feature-zkir-v3 --skip-zk p.compact out-v3
unimplemented: #[#{vminstr lq1cj1pj3rvudufd259oti1td-51389} "ckpt" ()]
Internal error (please report): Exception: failed assertion not-implemented at line 648, char 21 of compiler/zkir-v3-passes/reduce-to-zkir.ss
```

0.34.0 fails the same way, at line 612 of the same file. (For 0.34.0 the
pragma has to read `>= 0.26`.)

## Impact

`kernel.checkpoint()` is how a circuit ends its guaranteed segment and starts
a fallible one. Without it, every ledger operation of a ZKIR v3 circuit runs
in the guaranteed segment. So its whole cost counts against the node's
time-to-dismiss bound, and a contract has no way to move work out of it.

That matters because ZKIR v3 is not optional for every contract. Verifying a
secp256k1 ECDSA signature in a circuit needs the ZKIR v3 backend. So any
contract that accepts secp256k1 signatures, such as an account with a
secp256k1 owner key, gets no fallible segments.

## Expected

Either the ZKIR v3 backend lowers `ckpt` as the v2 backend does, or the
compiler reports that `kernel.checkpoint` is not supported under
`--feature-zkir-v3`, at the call site, rather than as an internal error.
