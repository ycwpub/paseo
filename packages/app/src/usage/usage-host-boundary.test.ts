import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { UsageRpcClient } from "../../../client/src/usage-rpc-client";
import { UsageSession } from "../../../server/src/server/usage/usage-session";
import { InvocationLedger } from "../../../server/src/server/usage/invocation-ledger";
import {
  UsageInboundSchema,
  type UsageOutboundMessage,
} from "@getpaseo/protocol/usage/usage-messages";
import { subscribeUsageAlerts } from "./usage-alert-source";

const homes: string[] = [];
const stops: Array<() => void> = [];
const services: UsageSession[] = [];
afterEach(async () => {
  stops.splice(0).forEach((stop) => stop());
  services.splice(0).forEach((service) => service.stop());
  vi.restoreAllMocks();
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

test.each([-60_000, 60_000, 0])(
  "host authority separates equal-time history and delayed live creation with clock skew %i",
  async (skew) => {
    const home = await mkdtemp(join(tmpdir(), "paseo-u3-boundary-"));
    homes.push(home);
    const appNow = Date.UTC(2026, 11, 2, 12);
    vi.spyOn(Date, "now").mockReturnValue(appNow);
    let hostNow = appNow + skew;
    const ledger = new InvocationLedger(home, () => hostNow);
    await ledger.setBudget({ amountUsd: 1, thresholds: [10, 20] });
    await ledger.begin({ invocationId: "old", agentId: "a", provider: "p" });
    await ledger.finish("old", "completed", { totalCostUsd: 0.1 });
    const [old] = await ledger.getBudgetAlerts();
    const replies = new Map<string, UsageOutboundMessage>();
    const source = {};
    const service = new UsageSession(ledger, (message, owner) => {
      expect(owner).toBe(source);
      replies.set(message.payload.requestId, message);
    });
    services.push(service);
    // Authentication owns activation. It happens before the first asynchronous history read.
    await service.activateSource(source);
    const firstRead = deferred<void>();
    const readStarted = deferred<void>();
    const rpc = new UsageRpcClient(
      async ({ message, requestId }) => {
        if (message.type === "usage.alerts.list.request") {
          readStarted.resolve();
          await firstRead.promise;
        }
        const request = UsageInboundSchema.parse(message);
        await service.dispatch(request, source);
        return replies.get(requestId ?? request.requestId)!.payload;
      },
      () => true,
      () => true,
    );
    const client = {
      supportsUsageLiveAlerts: () => true,
      listUsageLiveBudgetAlerts: rpc.listUsageLiveBudgetAlerts.bind(rpc),
      claimUsageLiveBudgetAlert: vi.fn(rpc.claimUsageLiveBudgetAlert.bind(rpc)),
      completeUsageBudgetAlert: vi.fn(rpc.completeUsageBudgetAlert.bind(rpc)),
    };
    const present = vi.fn(async () => true);
    stops.push(
      subscribeUsageAlerts({
        key: `host-${skew}`,
        serverId: "remote",
        client,
        present,
        isCurrent: () => true,
      }),
    );
    await readStarted.promise;
    // Equal time is distinct by ledger ordering; rollback must not suppress the live intent.
    if (skew < 0) hostNow -= 1000;
    await ledger.begin({ invocationId: "new", agentId: "a", provider: "p" });
    await ledger.finish("new", "completed", { totalCostUsd: 0.1 });
    const alerts = await ledger.getBudgetAlerts();
    const fresh = alerts.find((alert) => alert.id !== old!.id)!;
    firstRead.resolve();
    await vi.waitFor(() => expect(client.completeUsageBudgetAlert).toHaveBeenCalledOnce());
    expect(client.claimUsageLiveBudgetAlert).toHaveBeenCalledExactlyOnceWith(fresh.id);
    expect(present).toHaveBeenCalledOnce();
    expect(client.completeUsageBudgetAlert).toHaveBeenCalledExactlyOnceWith(fresh.id, "presented");
    expect((await ledger.getBudgetAlerts()).find((alert) => alert.id === old!.id)?.status).toBe(
      "pending",
    );
  },
);
