// The failures an application can tell apart. The account's own checks are
// named by the contract's assertion, exactly as Account.compact states it,
// so an application words a refusal its own way and never matches text
// itself; the other failures are the SDK's error classes, gathered here.

export { ArtefactFetchError } from './artefacts.ts';
export { NetworkConflictError } from './context.ts';
export { AccountOnRecordError, DeployInFlightError } from './deploy.ts';

// Every assertion of the account contract.
export const ACCOUNT_ASSERTIONS = [
  'already activated',
  'boot commitment is zero',
  'coin above max_coin_value',
  'coin of another color',
  'device already present',
  'device entry already present',
  'device key is the identity',
  'device key outside the prime-order subgroup',
  'empty scope',
  'envelope is not filed',
  'envelope-1 grantees are read-only',
  'grant already active',
  'grant expired',
  'grant not live',
  'grantee key of small order',
  'insufficient balance',
  'invalid grant signature',
  'invalid signature',
  'key is the point at infinity',
  'last device',
  'not the committed key',
  'object opening does not match',
  'operation not granted',
  'over the cap',
  'over the per-call cap',
  'per-call cap above cap',
  'rate windows are reserved',
  'read scope without read_pk_hash',
  'read-only scope with an object',
  'recipient not granted',
  'shielded scope without read',
  'spend scope without a usable cap',
  'spent opening does not match',
  'stale enc_pk',
  'stale epoch',
  'stale generation',
  'unknown device',
  'unknown device entry',
  'unknown grant',
] as const;

export type AccountAssertion = (typeof ACCOUNT_ASSERTIONS)[number];

// A call the account's own checks refused. It fails as the circuit runs,
// before a proof exists, so nothing was sent.
export class AccountRefusalError extends Error {
  readonly assertion: AccountAssertion;

  constructor(assertion: AccountAssertion, options?: ErrorOptions) {
    super(`the account refused the call: ${assertion}`, options);
    this.assertion = assertion;
  }
}

// The longest first, so an assertion that contains another ("over the
// per-call cap" holds "over the cap") is the one named.
const LONGEST_FIRST: readonly AccountAssertion[] = [...ACCOUNT_ASSERTIONS].sort((a, b) => b.length - a.length);

const messagesOf = (cause: unknown): readonly string[] => {
  const messages: string[] = [];
  for (let current = cause, depth = 0; current !== undefined && current !== null && depth < 8; depth++) {
    messages.push(current instanceof Error ? current.message : String(current));
    current = current instanceof Error ? current.cause : undefined;
  }
  return messages;
};

// The account's refusal in `cause`, or undefined when the account's checks
// are not what failed. midnight-js reports a failed assertion in the
// message of what it throws, or of what that error wraps.
export const accountRefusalOf = (cause: unknown): AccountRefusalError | undefined => {
  if (cause instanceof AccountRefusalError) return cause;
  for (const message of messagesOf(cause)) {
    const assertion = LONGEST_FIRST.find((candidate) => message.includes(candidate));
    if (assertion !== undefined) return new AccountRefusalError(assertion, { cause });
  }
  return undefined;
};
