// Values the account tests share.

import { type DeviceCall, INBOX_ENTRY_BYTES } from '../../src/index.ts';

// Night, the native unshielded token, is the all-zero color.
export const NIGHT = new Uint8Array(32);
export const COLOR = new Uint8Array(32).fill(0x33);

export const ALICE = { bytes: new Uint8Array(32).fill(0xa1) };
export const BOB = { bytes: new Uint8Array(32).fill(0xb0) };
// An agent's client_id under the Midnight Agent Identity Standard (section 4.4).
export const AGENT_CLIENT_ID = 'mais:agent-7';

export const SHOP = { bytes: new Uint8Array(32).fill(0x5e) };

export const inboxEntry = (fill: number): Uint8Array => new Uint8Array(INBOX_ENTRY_BYTES).fill(fill);

export const withdrawal = (amount: bigint): DeviceCall => ({ circuit: 'withdraw_unshielded', color: NIGHT, amount, recipient: ALICE.bytes });
