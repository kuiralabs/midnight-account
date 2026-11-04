// The contract entry point, read-only: the compiled contract, its circuits,
// the ledger's types, Night's color, and where this build of the contract is.

import { compiledContract } from '../build.ts';

export { type AccountCircuitId, type AccountPrivateState, ACCOUNT_BUILD, ACCOUNT_CIRCUITS, NIGHT, compiledAccount } from '../account.ts';
export type { Ledger } from '../../managed/Account/contract/index.js';
export { type AccountBuildName, ACCOUNT_BUILD_NAME, supportsCallerPin } from '../build.ts';
export const { ledger } = compiledContract;
// The private-state id every party's calls on the account use.
export { PRIVATE_STATE_ID } from '../providers.ts';
