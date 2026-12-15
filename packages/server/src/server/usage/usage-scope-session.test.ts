import { expect, test, vi } from "vitest";
import type { InvocationLedger, InvocationLedgerSnapshot } from "./invocation-ledger.js";
import { UsageScopeSession } from "./usage-scope-session.js";

test("correlates successful reads and suppresses retired sources and stopped sessions", async () => {
  let resolve!: (state: InvocationLedgerSnapshot) => void;
  const snapshot = vi.fn(
    () =>
      new Promise<InvocationLedgerSnapshot>((r) => {
        resolve = r;
      }),
  );
  const emit = vi.fn();
  const session = new UsageScopeSession({ snapshot } as unknown as InvocationLedger, emit);
  const request = {
    type: "usage.scopes.query.request" as const,
    requestId: "request",
    query: { from: 0, to: 10, scope: "project" as const },
  };
  const state: InvocationLedgerSnapshot = { version: 1, rows: [], counters: [], limits: [] };
  const source = {};
  const first = session.dispatch(request, source);
  resolve(state);
  await first;
  expect(emit).toHaveBeenCalledWith(
    expect.objectContaining({ payload: expect.objectContaining({ requestId: "request" }) }),
    source,
  );
  emit.mockClear();
  const pending = session.dispatch(request, source);
  session.detachSource(source);
  resolve(state);
  await pending;
  expect(emit).not.toHaveBeenCalled();
  const stopped = session.dispatch(request, {});
  session.stop();
  resolve(state);
  await stopped;
  expect(emit).not.toHaveBeenCalled();
});
