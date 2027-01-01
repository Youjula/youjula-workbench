// Background jobs (network timeouts, persistence, retries) outlive individual
// popout windows. Keep their timers on the original host, or on Node when
// running without a DOM. View animations use their element's own window.
export const runtimeTimers = typeof window !== "undefined" && typeof window.setTimeout === "function"
  ? window
  : process.getBuiltinModule("node:timers");
