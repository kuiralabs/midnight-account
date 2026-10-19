// Endpoints as the SDK reports them: never with the credentials, query or
// fragment an application may have put a key or a signature in.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { shownUrl } from '../src/urls.ts';

describe('an endpoint the SDK reports', () => {
  it('keeps its origin and path', () => {
    assert.equal(shownUrl('wss://indexer.example:8443/api/v4/graphql/ws'), 'wss://indexer.example:8443/api/v4/graphql/ws');
  });

  it('drops credentials, query and fragment', () => {
    assert.equal(shownUrl('https://user:secret@releases.example/build/key.prover?X-Amz-Signature=secret#frag'), 'https://releases.example/build/key.prover');
  });

  it('says nothing of a value that is not a URL', () => {
    assert.equal(shownUrl('not a url secret'), '(an endpoint that is not a URL)');
  });
});
