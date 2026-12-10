// Node's fetch has no cookie jar, but Yahoo's crumb session needs one (a phone's fetch keeps cookies
// itself). Installs a small jar for yahoo.com requests on the global fetch; other hosts are untouched.
// Used by the Glintick server and the MCP server.
let installed = false;

export function installYahooCookieJar() {
  if (installed) return;
  installed = true;
  const jar = new Map<string, string>();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!/yahoo\.com/.test(url)) return realFetch(input, init);
    const headers = new Headers(init.headers ?? {});
    if (jar.size) headers.set('Cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
    const res = await realFetch(input, { ...init, headers, redirect: 'follow' });
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
    }
    return res;
  }) as typeof fetch;
}
