import { describe, expect, it } from "vitest";
import { PersonaExecutor, claimKey, type ExecutionJournal, type JournalEntry } from "./executor.js";
import type { DeviceToolClaim, DeviceToolReceipt } from "../../../protocol/src/device-tools.js";

class Journal implements ExecutionJournal {
  entries = new Map<string, JournalEntry>();
  async reserve(key: string, entry: JournalEntry) {
    const old = this.entries.get(key);
    if (!old) this.entries.set(key, entry);
    return old ?? null;
  }
  async finish(key: string, receipt: DeviceToolReceipt) {
    this.entries.get(key)!.receipt = receipt;
  }
  async pending() {
    return [...this.entries.values()].filter((e) => !e.acknowledged);
  }
  async acknowledge(key: string) {
    this.entries.get(key)!.acknowledged = true;
  }
}
const claim: DeviceToolClaim = {
  requestId: "request",
  revision: 1,
  claimId: "claim",
  ownerId: "owner",
  deviceId: "device",
  registrationRevision: 1,
  agentId: "agent",
  permissionId: "permission",
  deadline: 200,
  confirmed: true,
  call: { tool: "clipboard.write", args: { text: "hello" } },
};
function fixture(journal = new Journal()) {
  let calls = 0;
  const receipts: DeviceToolReceipt[] = [];
  const executor = new PersonaExecutor({
    identity: { ownerId: "owner", deviceId: "device", revision: 1 },
    journal,
    now: () => 100,
    resultId: () => "result",
    foreground: () => true,
    adapter: {
      capabilities: async () => ["clipboard.write"],
      execute: async () => {
        calls++;
        return { status: "succeeded", output: { written: true } };
      },
    },
    transport: {
      dispatch: async (message) => {
        if (message.action !== "receipt") throw new Error("unexpected action");
        receipts.push(message.receipt);
        return {
          action: "receipt",
          data: {
            ack: {
              requestId: "request",
              revision: 1,
              claimId: "claim",
              resultId: "result",
              ownerId: "owner",
              deviceId: "device",
            },
          },
        };
      },
    },
  });
  return { executor, journal, receipts, calls: () => calls };
}
describe("native Persona claim boundary", () => {
  it("records late native success as uncertain if the lease ended before delivery", async () => {
    const f = fixture();
    f.executor.input.adapter.execute = async () => {
      f.executor.cancel(claim);
      return { status: "succeeded", output: { written: true } };
    };
    await f.executor.execute(claim);
    expect(f.receipts[0].status).toBe("unknown");
    expect(f.receipts[0]).not.toHaveProperty("output");
  });
  it("remembers cancellation that arrives before claim delivery", async () => {
    const f = fixture();
    f.executor.cancel(claim);
    await expect(f.executor.execute(claim)).rejects.toThrow();
    expect(f.calls()).toBe(0);
    expect(f.journal.entries.size).toBe(0);
  });
  it("rejects conflicting simultaneous deliveries before joining the active promise", async () => {
    const f = fixture();
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.executor.input.adapter.capabilities = async () => {
      await wait;
      return ["clipboard.write"];
    };
    const active = f.executor.execute(claim);
    const conflict = f.executor.execute({
      ...claim,
      call: { ...claim.call, args: { text: "other" } },
    });
    const rejection = expect(conflict).rejects.toThrow("Conflicting");
    release();
    await active;
    await rejection;
    expect(f.calls()).toBe(1);
  });
  it.each(["expired", "cancelled", "logout", "authority"])(
    "cannot mutate after pending OS authorization: %s",
    async (reason) => {
      const f = fixture();
      let authorized!: () => void;
      let entered!: () => void;
      const permission = new Promise<void>((resolve) => {
        authorized = resolve;
      });
      const entering = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let mutations = 0;
      f.executor.input.adapter.execute = async (_call, context) => {
        entered();
        await permission;
        if (
          context.signal.aborted ||
          !context.currentAuthority() ||
          context.expiresAt <= f.executor.input.now()
        )
          return {
            status: "failed",
            error: { code: "unavailable", message: "Native authority ended" },
          };
        mutations++;
        return { status: "succeeded", output: {} };
      };
      const active = f.executor.execute(claim);
      await entering;
      if (reason === "expired") f.executor.input.now = () => claim.deadline;
      if (reason === "cancelled") f.executor.cancel(claim);
      if (reason === "logout") f.executor.dispose();
      if (reason === "authority") f.executor.input.identity.revision++;
      authorized();
      await active;
      expect(mutations).toBe(0);
      expect(f.receipts[0].status).toBe("failed");
      await f.executor.execute(claim).catch(() => {});
      expect(mutations).toBe(0);
    },
  );
  it("does not enter native code if the session is revoked during capability discovery", async () => {
    const f = fixture();
    f.executor.input.adapter.capabilities = async () => {
      f.executor.dispose();
      return ["clipboard.write"];
    };
    await f.executor.execute(claim);
    expect(f.calls()).toBe(0);
    expect(f.receipts[0].status).toBe("failed");
  });
  it("executes a confirmed tuple once, including simultaneous deliveries", async () => {
    const f = fixture();
    await Promise.all([f.executor.execute(claim), f.executor.execute(claim)]);
    expect(f.calls()).toBe(1);
    expect(f.receipts.every((r) => r.status === "succeeded")).toBe(true);
  });
  it("rejects expired, foreign, unconfirmed and stale registrations before execution", async () => {
    for (const change of [
      { deadline: 99 },
      { ownerId: "other" },
      { confirmed: false },
      { registrationRevision: 2 },
    ]) {
      const f = fixture();
      await expect(f.executor.execute({ ...claim, ...change })).rejects.toThrow();
      expect(f.calls()).toBe(0);
    }
  });
  it("never repeats an interrupted operation after process recovery", async () => {
    const f = fixture();
    await f.journal.reserve("owner/device/request/1/claim", {
      claim,
      resultId: "result",
      receipt: null,
      acknowledged: false,
    });
    await f.executor.recover();
    expect(f.calls()).toBe(0);
    expect(f.receipts[0].status).toBe("unknown");
  });
  it("preserves an immutable result until the matching authenticated ACK", async () => {
    const f = fixture();
    f.executor.input.transport.dispatch = async () => ({
      action: "receipt",
      data: {
        ack: {
          requestId: "request",
          revision: 1,
          claimId: "wrong",
          resultId: "result",
          ownerId: "owner",
          deviceId: "device",
        },
      },
    });
    await expect(f.executor.execute(claim)).rejects.toThrow("ACK");
    expect((await f.journal.pending()).length).toBe(1);
    expect(f.calls()).toBe(1);
  });
  it("refuses a conflicting payload for an already reserved tuple", async () => {
    const f = fixture();
    await f.executor.execute(claim);
    await expect(
      f.executor.execute({ ...claim, call: { ...claim.call, args: { text: "changed" } } }),
    ).rejects.toThrow("Conflicting");
    expect(f.calls()).toBe(1);
  });
  it("fails unsupported and background requests without entering native code", async () => {
    for (const kind of ["unsupported", "background"]) {
      const f = fixture();
      if (kind === "unsupported") f.executor.input.adapter.capabilities = async () => [];
      else f.executor.input.foreground = () => false;
      await f.executor.execute(claim);
      expect(f.calls()).toBe(0);
      expect(f.receipts[0].status).toBe("failed");
    }
  });
  it("rechecks the deadline after asynchronous capability discovery", async () => {
    const f = fixture();
    f.executor.input.adapter.capabilities = async () => {
      f.executor.input.now = () => 201;
      return ["clipboard.write"];
    };
    await f.executor.execute(claim);
    expect(f.calls()).toBe(0);
    expect(f.receipts[0].status).toBe("failed");
  });
  it("persists thrown native writes as unknown, never retries the mutation", async () => {
    const f = fixture();
    let attempts = 0;
    f.executor.input.adapter.execute = async () => {
      attempts++;
      throw new Error("Provider disconnected");
    };
    await f.executor.execute(claim);
    await f.executor.execute(claim);
    expect(attempts).toBe(1);
    expect(f.receipts[0].status).toBe("unknown");
  });
  it("retains committed-contact uncertainty and raw-contact evidence across receipt redelivery", async () => {
    const f = fixture();
    const contact: DeviceToolClaim = {
      ...claim,
      call: { tool: "contacts.create", args: { givenName: "Test" } },
    };
    const error = {
      code: "native_error" as const,
      message:
        "Contact batch committed; rawContactUri=content://com.android.contacts/raw_contacts/42; aggregate ID unavailable. Inspect this raw contact; do not retry",
    };
    let attempts = 0;
    f.executor.input.adapter.capabilities = async () => ["contacts.create"];
    f.executor.input.adapter.execute = async () => {
      attempts++;
      return { status: "unknown", error };
    };
    const dispatch = f.executor.input.transport.dispatch;
    f.executor.input.transport.dispatch = async () => {
      throw new Error("offline");
    };
    await expect(f.executor.execute(contact)).rejects.toThrow("offline");
    f.executor.input.transport.dispatch = dispatch;
    await f.executor.execute(contact);
    expect(attempts).toBe(1);
    expect(f.receipts[0]).toEqual({
      requestId: "request",
      revision: 1,
      claimId: "claim",
      resultId: "result",
      status: "unknown",
      error,
    });
  });
  it("redelivers the exact receipt after transport failure without invoking native code", async () => {
    const f = fixture();
    const dispatch = f.executor.input.transport.dispatch;
    f.executor.input.transport.dispatch = async () => {
      throw new Error("offline");
    };
    await expect(f.executor.execute(claim)).rejects.toThrow("offline");
    const original = f.journal.entries.get(claimKey(claim))!.receipt;
    f.executor.input.transport.dispatch = dispatch;
    await f.executor.recover();
    expect(f.calls()).toBe(1);
    expect(f.receipts[0]).toEqual(original);
    expect(await f.journal.pending()).toEqual([]);
  });
  it("does not redeliver acknowledged tuples or recover a foreign owner's entries", async () => {
    const f = fixture();
    await f.executor.execute(claim);
    await f.executor.execute(claim);
    const foreign = { ...claim, ownerId: "other" };
    await f.journal.reserve(claimKey(foreign), {
      claim: foreign,
      resultId: "other",
      receipt: null,
      acknowledged: false,
    });
    await f.executor.recover();
    expect(f.receipts).toHaveLength(1);
    expect(f.calls()).toBe(1);
  });
});
