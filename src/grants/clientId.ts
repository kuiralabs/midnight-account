// Section 4.4: the normalised forms a `client_id` may take. Anything else is
// refused with `invalid_request`, never normalised on the caller's behalf, so
// two parties hashing one origin always hash the same bytes.

export const INVALID_REQUEST = 'invalid_request';

export class InvalidClientId extends Error {
  readonly code = INVALID_REQUEST;
}

// The non-browser productions, each with the byte limit on its body.
const NON_BROWSER_FORMS: readonly (readonly [RegExp, number])[] = [
  [/^rdns:([a-z0-9-]+(?:\.[a-z0-9-]+)*)$/, 253],
  [/^mais:([a-z0-9._~-]+)$/, 128],
  [/^self:([a-z0-9_-]+)$/, 64],
];

// A browser origin in its RFC 6454 serialisation. The URL parser is the
// normaliser: an input that differs from its own parsed origin (upper case, a
// default port, a path, a trailing slash, a Unicode host) is not normalised.
const isBrowserOrigin = (clientId: string): boolean => {
  const origin = URL.parse(clientId)?.origin;
  return origin !== undefined && origin !== 'null' && origin === clientId;
};

export const isNormalisedClientId = (clientId: string): boolean =>
  NON_BROWSER_FORMS.some(([form, maxBytes]) => {
    const body = form.exec(clientId)?.[1];
    return body !== undefined && body.length <= maxBytes;
  }) || isBrowserOrigin(clientId);

export const assertNormalisedClientId = (clientId: string): string => {
  if (!isNormalisedClientId(clientId)) throw new InvalidClientId(`${INVALID_REQUEST}: client_id is not in a normalised form: ${clientId}`);
  return clientId;
};
