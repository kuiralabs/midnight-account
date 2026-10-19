// The repository's own sessions over a seed's wallet: a session that cannot
// be opened closes its connection, so the wallet it started is stopped and
// the command exits instead of hanging on the wallet's sync.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { openedOver } from '../app/seedWallets.ts';

const connection = () => {
  let closed = 0;
  return { close: async (): Promise<void> => void closed++, closed: () => closed };
};

describe('a session over a seed wallet', () => {
  it('closes its connection when it cannot be opened, and says why', async () => {
    const opened = connection();
    await assert.rejects(
      openedOver(opened, async () => {
        throw new Error('the indexer is unreachable');
      }),
      /the indexer is unreachable/,
    );
    assert.equal(opened.closed(), 1);
  });

  it('leaves its connection open when it opens', async () => {
    const opened = connection();
    assert.equal(await openedOver(opened, async () => 'session'), 'session');
    assert.equal(opened.closed(), 0);
  });
});
