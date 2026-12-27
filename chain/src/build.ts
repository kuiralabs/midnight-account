// The compiled account this process runs: compactc 0.37.0's build of
// ../account/contract/Account.compact, for compact-runtime 0.22, which the
// application installs (the SDK's peer dependency). The compiled contract
// checks that runtime as it loads.

import { ContractState as RuntimeContractState } from '@midnight-ntwrk/compact-runtime';
import * as compiledContract from '../managed/Account/contract/index.js';
import type { Ledger } from '../managed/Account/contract/index.js';

export { compiledContract };

// The build's directory, on the file system this module was loaded from; a
// page loads it over HTTP, and reads no file from there.
export const ACCOUNT_BUILD = decodeURIComponent(new URL('../managed/Account', import.meta.url).pathname);

// The account's ledger fields in a contract state the ledger decoded
// (ledger-v9's ContractState, as contractStateAt gives). compact-runtime has
// its own copy of the ledger's state classes, and the compiled contract reads
// only those, so the state is decoded again by compact-runtime first.
export const accountLedgerOf = (state: { serialize(): Uint8Array }): Ledger => compiledContract.ledger(RuntimeContractState.deserialize(state.serialize()).data);
