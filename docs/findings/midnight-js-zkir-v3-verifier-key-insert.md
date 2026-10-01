# midnight-js cannot insert a verifier key built with ZKIR v3

**For:** midnight-js (the `@midnight-ntwrk/compact-js` package it pins)
**Versions:** compact-js 3.0.0-rc.0, rc.2 and rc.3 (every 3.0.0 prerelease), as pinned by midnight-js 5.0.0-rc.1; ledger-v9 1.0.0-rc.5; Compact 0.34.0 and 0.35.0 with `--feature-zkir-v3`

## Summary

A contract compiled with `--feature-zkir-v3` writes its verifier keys with the
header `midnight:verifier-key[v7]:`. When midnight-js adds such a key to a
deployed contract (`submitInsertVerifierKeyTx`, or any maintenance insert),
compact-js wraps it at contract-operation version `'v3'`. That version expects
a `verifier-key[v6]` header, so the update fails before any transaction exists:

```
ContractConfigurationError: Failed to build the contract maintenance update
  [cause]: Error: expected header tag 'midnight:verifier-key[v6]:', got 'midnight:verifier-key[v7]:'
```

Ledger 9 already has the right version: `ContractOperationVersion` and
`ContractOperationVersionedVerifierKey` accept `'v3' | 'v4'`, and a `v7` key
inserted at `'v4'` is accepted by a ledger-9 node.

## Where

`dist/esm/effect/internal/ledger/v9.js` in compact-js:

```js
const CONTRACT_OPERATION_VERSION = 'v3';
export const makeContractOperationVersion = () => new ContractOperationVersion(CONTRACT_OPERATION_VERSION);
export const makeVersionedVerifierKey = (verifierKey) => new ContractOperationVersionedVerifierKey(CONTRACT_OPERATION_VERSION, verifierKey);
```

`makeVersionedVerifierKey` is what `addOrReplaceContractOperation` uses in
`dist/esm/effect/internal/executable.js`. `makeContractOperationVersion` is
what `removeContractOperation` uses. I checked the packed tarballs of rc.0,
rc.2 and rc.3: all three have `'v3'`. The `latest` tag is still 2.5.3.

## Reproduce

1. Compile any contract with `compact compile --feature-zkir-v3`.
2. Deploy it with some entry points left out of the deploy.
3. Insert one of the missing keys with `submitInsertVerifierKeyTx`, or through
   `createCircuitMaintenanceTxInterface(...).insertVerifierKey(...)`.
4. The insert fails with the error above.

Deploying a ZKIR v3 contract does work. Only the maintenance path is
affected. That path is the only way to deploy a contract whose verifier keys
exceed one transaction's limit: the deploy carries some keys, and maintenance
updates add the rest.

## Impact

A large ZKIR v3 contract cannot be completed through midnight-js. I hit this
with a 30-circuit account contract whose keys total 73,806 bytes. A single
deploy is refused ("exceeded block limit in transaction fee computation"), so
the contract has to be deployed in waves.

## Workaround

I build the maintenance update by hand on the ledger-v9 API, as compact-js
does, at the version the key carries:

```ts
new MaintenanceUpdate(address, [new VerifierKeyInsert(circuit, new ContractOperationVersionedVerifierKey('v4', key))], counter)
```

I sign `dataToSign` with the maintenance authority's key, add the signature
with `addSignature`, and submit the result with midnight-js's own
`submitTx`. The node accepts it.

## Suggested fix

Choose the operation version from the key rather than fixing it per ledger
era. The key's own header names its version (`v6` → `'v3'`, `v7` → `'v4'`);
alternatively, use the version of the build that produced it. The same
applies to `makeContractOperationVersion` in `VerifierKeyRemove`.
