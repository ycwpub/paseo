import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { InvocationLedger } from "./invocation-ledger.js";
import { getUsageLedger, registerUsageLedger } from "./usage-runtime.js";

it("binds the existing host ledger and removes only its own lifecycle registration", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-usage-runtime-"));
  const host = {};
  const ledger = new InvocationLedger(home);
  const unregister = registerUsageLedger(host, ledger);
  try {
    expect(getUsageLedger(host)).toBe(ledger);
    expect(getUsageLedger({})).toBeUndefined();
    expect(() => registerUsageLedger(host, ledger)).toThrow("already registered");
    unregister();
    expect(getUsageLedger(host)).toBeUndefined();
    const replacement = new InvocationLedger(home);
    const stop = registerUsageLedger(host, replacement);
    unregister();
    expect(getUsageLedger(host)).toBe(replacement);
    stop();
    expect(getUsageLedger(host)).toBeUndefined();
  } finally {
    unregister();
    await rm(home, { recursive: true, force: true });
  }
});
