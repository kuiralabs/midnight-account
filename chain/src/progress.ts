// What the SDK reports while it works, as events an application shows or
// not. The SDK prints nothing: each event is a value, and its wording is
// the application's, or describeProgress's for one that wants the SDK's.

import { appendTransactions } from './mailbox.ts';

// The on-chain steps whose duration is reported, each named for its circuit;
// why a step ran (a retry, the rotation a revocation owes) is its reason.
export type Step =
  | 'issue-grant'
  | 'revoke-grant'
  | 'revoke-all-grants'
  | 'rotate-enc-key'
  | 'append-inbox'
  | 'add-device'
  | 'welcome-device'
  | 'remove-device';

export type ProgressEvent =
  // A step that landed, and how long it took. A rotation names why it ran;
  // a mailbox append, how many inbox entries it took.
  | { readonly kind: 'step'; readonly step: Step; readonly seconds: number; readonly reason?: string; readonly parts?: number }
  // The current secret re-sealed to a live read grant after a rotation.
  | { readonly kind: 'resealed'; readonly slot: number | undefined }
  // A live read grant on chain the owner's records hold no key for: its
  // agent must be reconnected.
  | { readonly kind: 'unlisted-grant'; readonly grantId: string }
  // Held coins re-encrypted under a new enc_key.
  | { readonly kind: 'reencrypted'; readonly coins: number }
  // An issue an interrupted run left: sealed now, landed but no longer live,
  // or abandoned because it can no longer land.
  | { readonly kind: 'interrupted-issue'; readonly slot: number | undefined; readonly outcome: 'sealed' | 'lapsed' | 'abandoned' }
  // Change coins an interrupted run left without an inbox entry, given one.
  | { readonly kind: 'changes-backfilled'; readonly coins: number }
  // A large proving key or circuit file being fetched into the cache, once,
  // and then fetched.
  | { readonly kind: 'artefact-fetching'; readonly file: string; readonly megabytes: number; readonly from: string }
  | { readonly kind: 'artefact-fetched'; readonly file: string; readonly seconds: number }
  // The deploy's first wave landed.
  | { readonly kind: 'deployed'; readonly address: string; readonly circuits: number; readonly seconds: number; readonly blockHeight: number }
  // A maintenance update inserting verifier keys landed.
  | { readonly kind: 'verifier-keys-inserted'; readonly keys: number; readonly bytes: number; readonly seconds: number; readonly isAuthorityRetired: boolean }
  // Every verifier key is on chain and the maintenance authority is retired.
  | { readonly kind: 'deploy-complete'; readonly circuits: number; readonly authorityCounter: bigint };

export type ProgressListener = (event: ProgressEvent) => void;

// The listener that hears nothing: the default wherever none is given.
export const ignoreProgress: ProgressListener = () => {};

const STEP_NAMES: Readonly<Record<Step, string>> = {
  'issue-grant': 'issue_grant',
  'revoke-grant': 'revoke_grant',
  'revoke-all-grants': 'revoke_all_grants',
  'rotate-enc-key': 'rotate_enc_key',
  'append-inbox': 'inbox: append',
  'add-device': 'add_device',
  'welcome-device': 'owner-device mailbox: the account sealed to the new device,',
  'remove-device': 'remove_device',
};

const seconds = (value: number): string => `${value.toFixed(1)} s`;

// Inbox entries and the transactions they took (src/mailbox.ts batches them).
const entriesIn = (parts: number): string => {
  const transactions = appendTransactions(parts);
  return `${parts} ${parts === 1 ? 'entry' : 'entries'} in ${transactions} ${transactions === 1 ? 'transaction' : 'transactions'}`;
};

// The SDK's own wording of an event, for an application that shows it as is.
export const describeProgress = (event: ProgressEvent): string => {
  switch (event.kind) {
    case 'step': {
      const name = `${event.reason === undefined ? '' : `${event.reason}: `}${STEP_NAMES[event.step]}${event.parts === undefined ? '' : ` ${entriesIn(event.parts)}`}`;
      return `${name}: ${seconds(event.seconds)}`;
    }
    case 'resealed':
      return `  re-sealed the current secret to the live read grant at slot ${event.slot}`;
    case 'unlisted-grant':
      return `  the live read grant ${event.grantId} is not in the roster: it requires reconnection`;
    case 'reencrypted':
      return `  re-encrypted ${event.coins} held coin(s) under the new enc_key`;
    case 'interrupted-issue':
      return {
        sealed: `  sealed the view of the grant at slot ${event.slot}, which landed in an interrupted run`,
        lapsed: `  the grant at slot ${event.slot} landed in an interrupted run and is no longer live: nothing to seal`,
        abandoned: `  abandoned the grant at slot ${event.slot}: its interrupted issue never landed, and no longer can`,
      }[event.outcome];
    case 'changes-backfilled':
      return `  backfilled ${event.coins} change coin(s) an interrupted run left without an inbox entry`;
    case 'artefact-fetching':
      return `  fetching ${event.file} (${event.megabytes} MB), once, from ${event.from}`;
    case 'artefact-fetched':
      return `  fetched ${event.file} in ${seconds(event.seconds)}`;
    case 'deployed':
      return `wave 1: deployed ${event.address} with ${event.circuits} circuits in ${seconds(event.seconds)} (block ${event.blockHeight})`;
    case 'verifier-keys-inserted':
      return `maintenance update: ${event.keys} keys, ${event.bytes} bytes, ${seconds(event.seconds)}${event.isAuthorityRetired ? ', authority retired' : ''}`;
    case 'deploy-complete':
      return `all ${event.circuits} verifier keys on chain match the build; the maintenance authority is retired (counter ${event.authorityCounter})`;
  }
};

// Times one on-chain step and reports it.
export const timedStep = async <T>(listener: ProgressListener, step: Step, run: () => Promise<T>, detail: { readonly reason?: string; readonly parts?: number } = {}): Promise<T> => {
  const startedAt = performance.now();
  const result = await run();
  listener({ kind: 'step', step, seconds: (performance.now() - startedAt) / 1000, ...detail });
  return result;
};
