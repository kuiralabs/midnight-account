// The compiled account this process runs: the build for the Compact runtime
// the application installed. The SDK takes Midnight's libraries from the
// application (its peer dependencies), so one package serves both library
// sets in use: Midnight's ledger-9 finals (compact-runtime 0.21, compactc
// 0.36, the local ledger-9 networks) and the set stagenet runs (compact-runtime
// 0.18, compactc 0.33). Each compiled contract checks the runtime it was built
// for as it loads, so only the matching one is ever imported. The stagenet
// build has no caller pin: its toolchain has no `kernel.caller()`
// (../account/scripts/stagenetContract.ts).

import { ContractState as RuntimeContractState, versionString } from '@midnight-ntwrk/compact-runtime';
import type { Ledger } from '../managed/Account/contract/index.js';

// The type of either build: the stagenet build is generated from the same
// source, with the same ledger and circuits.
type CompiledAccount = typeof import('../managed/Account/contract/index.js');

export type AccountBuildName = 'Account' | 'AccountStagenet';

// The build for a runtime version: the stagenet build for 0.18, the release
// candidates' for anything else.
export const buildNameFor = (runtimeVersion: string): AccountBuildName => (runtimeVersion.startsWith('0.18.') ? 'AccountStagenet' : 'Account');

export const ACCOUNT_BUILD_NAME: AccountBuildName = buildNameFor(versionString);

// The stagenet build lacks two exports compactc 0.35 added (circuitSignatures,
// declaredInterfaces), which compact-runtime 0.18 does not read; it is loaded
// only under 0.18, so it is typed as the Account build.
export const compiledContract: CompiledAccount =
  ACCOUNT_BUILD_NAME === 'AccountStagenet'
    ? ((await import('../managed/AccountStagenet/contract/index.js')) as unknown as CompiledAccount)
    : await import('../managed/Account/contract/index.js');

// Whether a grant may pin the contract that calls the account (the grants
// draft's caller revision). False on the stagenet build, which refuses a
// pinned grant; the SDK refuses one before any transaction (CallerPinUnsupportedError).
export const supportsCallerPin = (): boolean => ACCOUNT_BUILD_NAME === 'Account';

// The build's directory, on the file system this module was loaded from; a
// page loads it over HTTP, and reads no file from there.
export const ACCOUNT_BUILD = decodeURIComponent(new URL(`../managed/${ACCOUNT_BUILD_NAME}`, import.meta.url).pathname);

// The account's ledger fields in a contract state the ledger decoded
// (ledger-v9's ContractState, as contractStateAt gives). compact-runtime has
// its own copy of the ledger's state classes, and the compiled contract reads
// only those, so the state is decoded again by compact-runtime first.
export const accountLedgerOf = (state: { serialize(): Uint8Array }): Ledger => compiledContract.ledger(RuntimeContractState.deserialize(state.serialize()).data);
