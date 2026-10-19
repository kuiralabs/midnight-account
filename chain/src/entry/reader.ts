// The reader entry point, for anyone: an account read without a wallet, and
// a grant's standing as its grantee sees it.

export { type AccountReader, type GrantStanding, type SlotStanding, accountReader, findGrant, grantStanding, opensSpentCommit } from '../reader.ts';
