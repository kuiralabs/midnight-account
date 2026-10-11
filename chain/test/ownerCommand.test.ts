// The owner's command line as a function: a caller brings the session (one
// another wallet pays for, say) and takes the result where it wants it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { grantRequestLink, v1PublicKey, v1SecretKey } from '@kuiralabs/midnight-account';
import { runOwner } from '../cli/owner.ts';
import type { Session } from '../src/session.ts';

// A session that only knows how to close: a command that reached for the
// chain or the owner's keys through it would throw.
const closingSession = (): { readonly session: Session; readonly wasClosed: () => boolean } => {
  let isClosed = false;
  const session = new Proxy({} as Session, {
    get: (_, property) => {
      if (property === 'close') return async (): Promise<void> => void (isClosed = true);
      if (property === 'then') return undefined;
      throw new Error(`the command used session.${String(property)}`);
    },
  });
  return { session, wasClosed: () => isClosed };
};

const run = async (argv: readonly string[]) => {
  const { session, wasClosed } = closingSession();
  const written: string[] = [];
  let opened = 0;
  const errors: string[] = [];
  const consoleError = console.error;
  console.error = (text: string): void => void errors.push(text);
  try {
    const exitCode = await runOwner(argv, async () => (opened++, session), (text) => void written.push(text));
    return { exitCode, written, opened, wasClosed: wasClosed(), errors };
  } finally {
    console.error = consoleError;
  }
};

const REQUEST_LINK = grantRequestLink({
  account: 'ab'.repeat(32),
  clientId: 'rdns:org.example.agent',
  slot: 3,
  granteeKey: { arm: 'v1', pk: v1PublicKey(v1SecretKey()) },
  readPk: new Uint8Array(32).fill(7),
  payTo: new Uint8Array(32),
  payToKind: 0,
});

describe('a command line that is not well formed', () => {
  it('is refused as usage before any session is opened', async () => {
    for (const argv of [['no-such-command'], ['status', '--yes'], ['grants', '--cap', '5'], ['status', 'extra']]) {
      const result = await run(argv);
      assert.equal(result.exitCode, 2, argv.join(' '));
      assert.equal(result.opened, 0, argv.join(' '));
      assert.deepEqual(result.written, []);
    }
  });

  it('with a missing argument, closes the session it opened', async () => {
    const result = await run(['revoke']);
    assert.equal(result.exitCode, 2);
    assert.deepEqual(result.errors, ['revoke needs a grant id or a slot']);
    assert.equal(result.wasClosed, true);
  });
});

describe('issue without --yes', () => {
  it('writes what the request asks for to the caller, as JSON, and signs nothing', async () => {
    const result = await run(['issue', REQUEST_LINK, '--cap', '900', '--json']);
    assert.equal(result.exitCode, 0);
    assert.equal(result.written.length, 1);
    const shown = JSON.parse(result.written[0] ?? '');
    assert.equal(shown.confirmed, false);
    assert.deepEqual(
      { account: shown.request.account, clientId: shown.request.clientId, slot: shown.request.slot, grantee: shown.request.grantee, payee: shown.request.payee, cap: shown.request.cap },
      { account: 'ab'.repeat(32), clientId: 'rdns:org.example.agent', slot: 3, grantee: 'v1', payee: 'any shielded coin key', cap: '900' },
    );
    assert.equal(result.wasClosed, true);
  });

  it('refuses a link that is not a grant request, as usage', async () => {
    const result = await run(['issue', 'midnight-mandate:grant-request?r=AAAA']);
    assert.equal(result.exitCode, 2);
    assert.deepEqual(result.written, []);
  });
});
