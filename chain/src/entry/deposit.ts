// The deposit entry point, for anyone: a shielded deposit into an account,
// sealed to its encryption key.

export { type Connection, connectOver } from '../connect.ts';
export { type FeeWallet, type PrivateStateLocation } from '../providers.ts';
export { depositShielded } from '../deposit.ts';
