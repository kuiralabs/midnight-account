// What differs between the two midnight-js lines the SDK runs on, in one
// place. The application installs one (the SDK's peer dependencies): the
// release candidates (5.0.0-rc), whose providers name the ledger eras they
// support and whose proof provider takes a versioned transaction; or the line
// stagenet runs (5.0.0-beta.6), which has neither. Which one is installed is
// read from the library itself, never assumed.

import * as midnightTypes from '@midnight-ntwrk/midnight-js-types';
import type { MidnightProvider, ProofProvider, WalletProvider } from '@midnight-ntwrk/midnight-js-types';

type Types = typeof midnightTypes;
const installed: Partial<Types> = midnightTypes;

// Whether the installed midnight-js names ledger eras (the release candidates).
export const namesEras: boolean = typeof installed.createWalletProvider === 'function';

// A provider's parts over ledger-9 transactions, as midnight-js's factories
// take them on the release candidates, and as the beta line's providers are.
type WalletParts = Parameters<Types['createWalletProvider']>[0];
type SubmitTx = Parameters<Types['createMidnightProvider']>[0];

// A wallet provider over its parts, as the installed midnight-js takes one.
export const walletProviderOf = (parts: WalletParts): WalletProvider =>
  namesEras && installed.createWalletProvider !== undefined ? installed.createWalletProvider(parts) : (parts as unknown as WalletProvider);

// A midnight provider over a submit function, as the installed midnight-js takes one.
export const midnightProviderOf = (submitTx: SubmitTx): MidnightProvider =>
  namesEras && installed.createMidnightProvider !== undefined ? installed.createMidnightProvider(submitTx) : ({ submitTx } as unknown as MidnightProvider);

// The proof of an unproven ledger-9 transaction: versioned on the release
// candidates, plain on the beta line.
export const proveLedger9 = (proofProvider: ProofProvider, unprovenTx: unknown): ReturnType<ProofProvider['proveTx']> =>
  namesEras ? proofProvider.proveTx({ version: 'v9', tx: unprovenTx } as never) : proofProvider.proveTx(unprovenTx as never);
