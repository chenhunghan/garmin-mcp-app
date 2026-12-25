/**
 * fetch() with a limit on the whole answer, its body included: requests that
 * share a token renewal all wait for it. It's a timer that's cleared, because
 * AbortSignal.timeout() keeps a Durable Object awake until it fires.
 */
export async function fetchWithin(
  ms: number,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(new Error(`no answer in ${ms / 1000} seconds`)), ms);
  try {
    const resp = await fetch(url, { ...init, signal: late.signal });
    const body = await resp.arrayBuffer();
    const { status, statusText, headers } = resp;
    // An empty body must be null: a 204 can't have one
    return new Response(body.byteLength ? body : null, { status, statusText, headers });
  } finally {
    clearTimeout(timer);
  }
}
