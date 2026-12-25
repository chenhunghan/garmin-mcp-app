/**
 * For a view that asks again when the person picks something else: each call starts a
 * request and returns whether it's still the newest one. The answer to an older one may
 * come last, and would show another range than the one picked.
 */
export function newestOnly(): () => () => boolean {
  let newest = 0;
  return () => {
    const id = ++newest;
    return () => id === newest;
  };
}
