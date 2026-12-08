import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { QueuedInputStore } from "./queued-input-store.js";
import { QueuedInputService } from "./queued-input-service.js";
import type { QueuedInputDelivery } from "./queued-input-service.js";

const dirs: string[] = [];
function home(): string {
  const dir = mkdtempSync(join(tmpdir(), "paseo-r3-service-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function enqueueInput(agentId = "agent-1", inputId = "input-1") {
  return {
    inputId,
    prompt: "frozen private input",
    resources: { selectedMcpServerIds: ["mcp-1"], selectedSkillIds: ["skill-1"] },
  } as const;
}
const actor = { clientId: "trusted-client", sessionId: "trusted-session" };

describe("R3 daemon queued input service", () => {
  it("acknowledges enqueue durably without waiting on the deliver boundary", async () => {
    const store = new QueuedInputStore(home());
    let delivered = 0;
    const service = new QueuedInputService(store, {
      runtimeGeneration: () => "runtime-1",
      deliver: async () => {
        delivered += 1;
        return { status: "accepted", nativeTurnId: "native-1" };
      },
    });
    const receipt = await service.enqueue("agent-1", enqueueInput(), actor);
    expect(receipt).toMatchObject({
      inputId: "input-1",
      agentId: "agent-1",
      revision: 1,
      status: "queued",
    });
    expect(receipt).not.toHaveProperty("options");
    expect(receipt).not.toHaveProperty("actor");
    expect(receipt).not.toHaveProperty("origin");
    expect(delivered).toBe(0);
  });

  it("writes the durable delivering intent before the native effect and records acceptance as delivered", async () => {
    const store = new QueuedInputStore(home());
    let statusDuringDeliver: string | undefined;
    let attemptGeneration: string | undefined;
    const service = new QueuedInputService(store, {
      runtimeGeneration: () => "runtime-2",
      deliver: async (record) => {
        statusDuringDeliver = record.status;
        attemptGeneration = record.attempt?.runtimeGeneration;
        return { status: "accepted", nativeTurnId: "native-1" };
      },
    });
    await service.enqueue("agent-1", enqueueInput(), actor);
    await service.drain("agent-1");
    expect(statusDuringDeliver).toBe("delivering");
    expect(attemptGeneration).toBe("runtime-2");
    expect((await store.get("agent-1", "input-1"))!.status).toBe("delivered");
  });

  it("records unavailable as unknown and never replays the same input", async () => {
    const store = new QueuedInputStore(home());
    let calls = 0;
    const service = new QueuedInputService(store, {
      runtimeGeneration: () => "runtime-3",
      deliver: async (): Promise<QueuedInputDelivery> => {
        calls += 1;
        return { status: "unavailable" };
      },
    });
    await service.enqueue("agent-1", enqueueInput(), actor);
    await service.drain("agent-1");
    expect((await store.get("agent-1", "input-1"))!.status).toBe("unknown");
    await service.drain("agent-1");
    expect(calls).toBe(1);
  });

  it("delivers only the first queued item per drain and leaves the rest queued", async () => {
    const store = new QueuedInputStore(home());
    const delivered: string[] = [];
    const service = new QueuedInputService(store, {
      runtimeGeneration: () => "runtime-5",
      deliver: async (record) => {
        delivered.push(record.inputId);
        return { status: "accepted", nativeTurnId: `native-${record.inputId}` };
      },
    });
    await service.enqueue("agent-1", enqueueInput("agent-1", "input-1"), actor);
    await service.enqueue("agent-1", enqueueInput("agent-1", "input-2"), actor);
    await service.drain("agent-1");
    expect(delivered).toEqual(["input-1"]);
    expect((await store.get("agent-1", "input-1"))!.status).toBe("delivered");
    expect((await store.get("agent-1", "input-2"))!.status).toBe("queued");
  });

  it("skips a head item that hits a concurrent revision conflict and keeps draining", async () => {
    class ConflictOnceStore extends QueuedInputStore {
      private injected = false;
      override async beginDelivery(
        owner: string,
        inputId: string,
        revision: number,
        runtimeGeneration: string,
      ) {
        if (!this.injected && inputId === "a") {
          this.injected = true;
          await super.edit("agent-1", "a", revision, { prompt: "concurrent edit" });
          throw new Error("revision");
        }
        return super.beginDelivery(owner, inputId, revision, runtimeGeneration);
      }
    }
    const store = new ConflictOnceStore(home());
    const delivered: string[] = [];
    const service = new QueuedInputService(store, {
      runtimeGeneration: () => "runtime-6",
      deliver: async (record) => {
        delivered.push(record.inputId);
        return { status: "accepted", nativeTurnId: `native-${record.inputId}` };
      },
    });
    await service.enqueue("agent-1", enqueueInput("agent-1", "a"), actor);
    await service.enqueue("agent-1", enqueueInput("agent-1", "b"), actor);
    await service.drain("agent-1");
    expect(delivered).toEqual(["a"]);
    expect((await store.get("agent-1", "a"))!.status).toBe("delivered");
    expect((await store.get("agent-1", "b"))!.status).toBe("queued");
    await service.drain("agent-1");
    expect(delivered).toEqual(["a", "b"]);
  });

  it("releases the agent worker after drain and leaves truthful state on stop", async () => {
    const store = new QueuedInputStore(home());
    const service = new QueuedInputService(store, {
      runtimeGeneration: () => "runtime-4",
      deliver: async () => ({ status: "accepted", nativeTurnId: "native-1" }),
    });
    await service.enqueue("agent-1", enqueueInput(), actor);
    await service.drain("agent-1");
    expect(await store.acquireWorker("agent-1")).not.toBeNull();
    await service.stop();
    expect(service.isStopped()).toBe(true);
  });
});
