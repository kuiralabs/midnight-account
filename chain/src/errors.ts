// The failures an application can tell apart. The account's own checks are
// named by the contract's assertion, exactly as Account.compact states it,
// and the node's refusal by its code, so an application words a refusal its
// own way and never matches text itself. The SDK raises both from its calls;
// the other failures are the SDK's error classes, gathered in the errors
// entry point.

// Every assertion of the account contract.
export const ACCOUNT_ASSERTIONS = [
  'a batch appends 1 to 4 entries',
  'absent caller with an address',
  'already activated',
  'an unused batch entry is not zero',
  'boot commitment is zero',
  'caller commits to the zero sentinel',
  'caller not a contract',
  'caller not granted',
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
  'read-only scope with a caller',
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
  override readonly name = 'AccountRefusalError';
  readonly assertion: AccountAssertion;

  constructor(assertion: AccountAssertion, options?: ErrorOptions) {
    super(`the account refused the call: ${assertion}`, options);
    this.assertion = assertion;
  }
}

// A transaction the node refused at admission (its `Invalid Transaction`
// with a custom code), so it never entered a block. 231 is the ledger's
// OutsideTimeToDismiss (docs/findings/node-time-to-dismiss-unshielded-deposit.md).
export class NodeRefusalError extends Error {
  override readonly name = 'NodeRefusalError';
  readonly code: number;

  constructor(code: number, options?: ErrorOptions) {
    super(`the node refused the transaction (custom error ${code})`, options);
    this.code = code;
  }
}

// compact-runtime's own form of a failed assertion, raised as its
// CompactError; recognised by its mark, since a contract module may resolve
// another copy of the runtime than the one the SDK imports.
const FAILED_ASSERT = 'failed assert: ';
const isCompactError = (value: unknown): value is Error => value instanceof Error && (value as { readonly isCompactError?: unknown }).isCompactError === true;
const ASSERTIONS: ReadonlySet<string> = new Set(ACCOUNT_ASSERTIONS);
const isAccountAssertion = (text: string): text is AccountAssertion => ASSERTIONS.has(text);

// The node's refusal as the wallet SDK reports it from the node's RPC.
const NODE_REFUSAL = /\b1010: Invalid Transaction: Custom error: (\d+)\b/;

const CAUSE_DEPTH = 8;

// `cause` and what it wraps, outermost first.
const causesOf = (cause: unknown): readonly unknown[] => {
  const chain: unknown[] = [];
  for (let current = cause; current !== undefined && current !== null && chain.length < CAUSE_DEPTH; current = current instanceof Error ? current.cause : undefined) {
    chain.push(current);
  }
  return chain;
};

// The account's refusal in `cause`: a CompactError of one of the contract's
// own assertions, there or in what it wraps. Undefined when the account's
// checks are not what failed.
export const accountRefusalOf = (cause: unknown): AccountRefusalError | undefined => {
  for (const error of causesOf(cause)) {
    if (error instanceof AccountRefusalError) return error;
    if (!isCompactError(error) || !error.message.startsWith(FAILED_ASSERT)) continue;
    const assertion = error.message.slice(FAILED_ASSERT.length);
    if (isAccountAssertion(assertion)) return new AccountRefusalError(assertion, { cause });
  }
  return undefined;
};

// The node's refusal in `cause`, there or in what it wraps.
export const nodeRefusalOf = (cause: unknown): NodeRefusalError | undefined => {
  for (const error of causesOf(cause)) {
    if (error instanceof NodeRefusalError) return error;
    const match = error instanceof Error ? NODE_REFUSAL.exec(error.message) : null;
    if (match?.[1] !== undefined) return new NodeRefusalError(Number(match[1]), { cause });
  }
  return undefined;
};

// What a failed call is, as the SDK raises it: the account's refusal, the
// node's, or the failure as it came.
export const classified = (cause: unknown): unknown => accountRefusalOf(cause) ?? nodeRefusalOf(cause) ?? cause;

// Runs `run`, raising its failure classified.
export const classifying = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    throw classified(error);
  }
};

// A proving artefact the application's key source could not fetch.
export class ArtefactFetchError extends Error {
  override readonly name = 'ArtefactFetchError';
}

// A grant that pins a calling contract, asked of a build with no caller pin
// (the stagenet build, src/build.ts): refused before any transaction.
export class CallerPinUnsupportedError extends Error {
  override readonly name = 'CallerPinUnsupportedError';
  readonly code = 'CALLER_PIN_UNSUPPORTED';
}
