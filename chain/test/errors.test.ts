// The account's refusals and the node's, as the SDK raises them: the
// account's are named by the contract's own assertions, recognised only in
// compact-runtime's CompactError of exactly that assertion; the node's by its
// code, in the form the wallet SDK reports it; and anything else is left as
// it came.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { CompactError } from '@midnight-ntwrk/compact-runtime';
import { RunningSpendMismatchError } from '../src/agent.ts';
import { ACCOUNT_ASSERTIONS, AccountRefusalError, NodeRefusalError, accountRefusalOf, classifying, nodeRefusalOf } from '../src/errors.ts';

const CONTRACT = new URL('../../account/contract/Account.compact', import.meta.url);

// As compact-runtime raises a failed assertion.
const failedAssert = (assertion: string): Error => new CompactError(`failed assert: ${assertion}`);

// As the node's refusal reached the SDK on the scratch chain: the RPC error,
// three wrappers down.
const nodeRefusal = (code: number): Error =>
  new Error("Unexpected error submitting scoped transaction '<unnamed>': (FiberFailure) SubmissionError: Transaction submission error", {
    cause: new Error('Transaction submission error', { cause: new Error('Transaction submission failed', { cause: new Error(`1010: Invalid Transaction: Custom error: ${code}`) }) }),
  });

describe("the account's refusals", () => {
  it('are every assertion the contract makes, and no other', () => {
    const asserted = new Set([...readFileSync(CONTRACT, 'utf8').matchAll(/assert\([^;]*?,\s*"([^"]+)"\)/gs)].map((match) => match[1]));
    assert.deepEqual([...ACCOUNT_ASSERTIONS].sort(), [...asserted].sort());
  });

  it('are named from the CompactError of a failed assertion', () => {
    const refusal = accountRefusalOf(failedAssert('grant not live'));
    assert.ok(refusal instanceof AccountRefusalError);
    assert.equal(refusal.assertion, 'grant not live');
    assert.equal(refusal.name, 'AccountRefusalError');
  });

  it('name exactly the assertion that failed, never one it contains', () => {
    assert.equal(accountRefusalOf(failedAssert('unknown device entry'))?.assertion, 'unknown device entry');
    assert.equal(accountRefusalOf(failedAssert('unknown device'))?.assertion, 'unknown device');
    assert.equal(accountRefusalOf(failedAssert('over the per-call cap'))?.assertion, 'over the per-call cap');
  });

  it('are found in an error that wraps one', () => {
    const wrapped = new Error('the call could not be built', { cause: failedAssert('recipient not granted') });
    assert.equal(accountRefusalOf(wrapped)?.assertion, 'recipient not granted');
  });

  it('are not read into an error that only uses the same words', () => {
    assert.equal(accountRefusalOf(new Error('failed assert: insufficient balance')), undefined);
    assert.equal(accountRefusalOf(new Error('the wallet has insufficient balance')), undefined);
    assert.equal(accountRefusalOf(failedAssert('an assertion of another contract')), undefined);
    assert.equal(accountRefusalOf(undefined), undefined);
  });
});

describe("the node's refusals", () => {
  it('are named by their code, from where the wallet SDK reports them', () => {
    const refusal = nodeRefusalOf(nodeRefusal(231));
    assert.ok(refusal instanceof NodeRefusalError);
    assert.equal(refusal.code, 231);
    assert.equal(refusal.name, 'NodeRefusalError');
  });

  it('are not found where the node refused nothing', () => {
    assert.equal(nodeRefusalOf(new Error('fetch failed')), undefined);
  });
});

describe('a call the SDK makes', () => {
  it('fails as the account refused it', async () => {
    await assert.rejects(
      classifying(async () => {
        throw failedAssert('grant expired');
      }),
      (error: unknown) => error instanceof AccountRefusalError && error.assertion === 'grant expired',
    );
  });

  it('fails as the node refused it', async () => {
    await assert.rejects(
      classifying(async () => {
        throw nodeRefusal(231);
      }),
      (error: unknown) => error instanceof NodeRefusalError && error.code === 231,
    );
  });

  it('fails as it came for anything else', async () => {
    const unreachable = new Error('fetch failed');
    await assert.rejects(
      classifying(async () => {
        throw unreachable;
      }),
      (error: unknown) => error === unreachable,
    );
  });
});

describe("an agent's running spend its store and the chain disagree on", () => {
  it('is a property of the failure, never part of its message', () => {
    const mismatch = new RunningSpendMismatchError(271_828n);
    assert.equal(mismatch.spent, 271_828n);
    assert.equal(mismatch.name, 'RunningSpendMismatchError');
    assert.ok(!mismatch.message.includes('271828'));
  });
});
