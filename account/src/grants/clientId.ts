// Section 4.4: the normalised forms a `client_id` may take. Anything else is
// refused with `invalid_request`, never normalised on the caller's behalf, so
// two parties hashing one origin always hash the same bytes.

export const INVALID_REQUEST = 'invalid_request';

export class InvalidClientId extends Error {
  readonly code = INVALID_REQUEST;
}

// An LDH label (RFC 5890): letters, digits and hyphens, 1 to 63 of them, not
// starting or ending with a hyphen; lowercase, as section 4.4 requires.
const LDH_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DOMAIN_MAX_BYTES = 253;

const isLdhDomain = (name: string): boolean => name.length <= DOMAIN_MAX_BYTES && name.split('.').every((label) => LDH_LABEL.test(label));

// The non-browser productions, each with the byte limit on its body.
const NON_BROWSER_FORMS: readonly (readonly [prefix: string, isBody: (body: string) => boolean])[] = [
  ['rdns:', isLdhDomain],
  ['mais:', (body) => /^[a-z0-9._~-]{1,128}$/.test(body)],
  ['self:', (body) => /^[a-z0-9_-]{1,64}$/.test(body)],
];

const BROWSER_SCHEMES = ['https:', 'http:'];
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

// A browser origin in its RFC 6454 serialisation, over http or https. The URL
// parser is the normaliser: an input that differs from its own parsed origin
// (upper case, a default port, a path, a trailing slash, a Unicode host) is
// not normalised. The parser admits host characters DNS does not, so a
// domain host must also be LDH labels; an IP literal passes as the parser
// wrote it.
const isBrowserOrigin = (clientId: string): boolean => {
  const url = URL.parse(clientId);
  if (url === null || !BROWSER_SCHEMES.includes(url.protocol) || url.origin !== clientId) return false;
  const host = url.hostname;
  return host.startsWith('[') || IPV4.test(host) || isLdhDomain(host);
};

export const isNormalisedClientId = (clientId: string): boolean =>
  NON_BROWSER_FORMS.some(([prefix, isBody]) => clientId.startsWith(prefix) && isBody(clientId.slice(prefix.length))) || isBrowserOrigin(clientId);

export const assertNormalisedClientId = (clientId: string): string => {
  if (!isNormalisedClientId(clientId)) throw new InvalidClientId(`${INVALID_REQUEST}: client_id is not in a normalised form: ${clientId}`);
  return clientId;
};
