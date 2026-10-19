// An endpoint as the SDK names it in what it reports: its origin and path,
// without credentials, query or fragment, where an application may have put
// a key or a signature.
export const shownUrl = (url: string | URL): string => {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return '(an endpoint that is not a URL)';
  }
};
