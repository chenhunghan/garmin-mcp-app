/** Loaded into the built command before it starts: every request it makes goes to the test. */
const { fetch } = globalThis;

globalThis.fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set("x-test-url", String(input));
  return fetch(process.env.TEST_FETCH_TO, { ...init, headers });
};
