// The context a Node application builds: its proving keys read from a
// directory laid out as compactc writes it, or from the SDK's cache
// (artefacts.ts), which fetches each file when first needed; and its
// private-state database an absolute path, so nothing lands under the
// working directory.

import { isAbsolute } from 'node:path';
import { NodeZkConfigProvider } from '@midnight-ntwrk/midnight-js-node-zk-config-provider';
import type { ArtefactCache } from './artefacts.ts';
import { type AccountContext, type Clock, type DatabaseCheck, contextOf } from './context.ts';
import type { ProgressListener } from './progress.ts';
import { type FeeWallet, type PrivateStateLocation, type PrivateStatePasswordChange, changePrivateStatePasswordWith } from './providers.ts';

// Where the proving keys are read from: a directory, or the SDK's cache.
export type ArtefactSource = string | ArtefactCache;

export type ContextOptions = {
  readonly network: AccountContext['network'];
  readonly artefacts: ArtefactSource;
  readonly clock?: Clock;
  readonly progress?: ProgressListener;
};

export const absoluteDatabase: DatabaseCheck = (database) => {
  if (!isAbsolute(database)) throw new Error(`the private-state database must be an absolute path, not ${JSON.stringify(database)}`);
};

export const accountContext = ({ network, artefacts, clock, progress }: ContextOptions): AccountContext => {
  if (typeof artefacts === 'string' && !isAbsolute(artefacts)) throw new Error(`the proving artefacts' directory must be an absolute path, not ${JSON.stringify(artefacts)}`);
  const keys = typeof artefacts === 'string' ? { provider: <K extends string>() => new NodeZkConfigProvider<K>(artefacts) } : artefacts;
  return contextOf({ network, keys, checkDatabase: absoluteDatabase, ...(clock === undefined ? {} : { clock }), ...(progress === undefined ? {} : { progress }) });
};

// Moves the account's private state at `location`, a LevelDB directory, to
// `newPassword` (providers.ts).
export const changePrivateStatePassword = (
  wallet: Pick<FeeWallet, 'getCoinPublicKey'>,
  contractAddress: string,
  location: PrivateStateLocation,
  newPassword: () => string | Promise<string>,
): Promise<PrivateStatePasswordChange> => changePrivateStatePasswordWith({ checkDatabase: absoluteDatabase }, wallet, contractAddress, location, newPassword);
