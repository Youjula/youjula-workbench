/** The demo substitutes page-local memory when bundling. A headless
 * caller has no workspace preferences and must not read Node's storage. */
export function getLocalStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    // A sandboxed renderer may throw on access to the property itself.
    return undefined;
  }
}
