import type { InvocationLedger } from "./invocation-ledger.js";

const ledgers = new WeakMap<object, InvocationLedger>();

/** Bootstrap binds its existing accounting ledger before the host accepts connections. */
export function registerUsageLedger(host: object, ledger: InvocationLedger): () => void {
  if (ledgers.has(host)) throw new Error("Usage ledger already registered");
  ledgers.set(host, ledger);
  return () => {
    if (ledgers.get(host) === ledger) ledgers.delete(host);
  };
}
export function getUsageLedger(host: object): InvocationLedger | undefined {
  return ledgers.get(host);
}
