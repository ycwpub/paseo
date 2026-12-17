import { mkdtemp, rm, readFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LarkPersonalTools, type PersonalToolHost } from "./service.js";
import * as privateFiles from "../../../private-files.js";

const homes: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
const input = {
  accountId: "account",
  accountVersion: 1,
  chatId: "123",
  text: "Hello",
  requestId: "request",
};
async function setup() {
  const home = await mkdtemp(path.join(os.tmpdir(), "paseo-personal-tools-"));
  homes.push(home);
  const deliver = vi.fn(async () => ({ messageId: "456" }));
  const recheck = vi.fn(() => {});
  const prepare = vi.fn(async () => ({ deliver, recheck }));
  const host: PersonalToolHost = {
    accounts: async () => [{ id: "account", name: "Me", version: 1, state: "connected" }],
    chats: async () => [{ id: "123", name: "Team" }],
    contacts: async () => [{ id: "789", name: "Peer" }],
    prepare,
  };
  const service = new LarkPersonalTools(home, host);
  await service.initialize();
  return { home, host, service, deliver, recheck, prepare };
}
describe("personal Lark agent tools", () => {
  it("discovers all six tools without requiring a Lark task", async () => {
    const { service } = await setup();
    expect(
      ((await service.call("agent:one", "list", {})) as { name: string }[]).map((t) => t.name),
    ).toEqual([
      "lark_personal_accounts",
      "lark_personal_chats",
      "lark_personal_contacts",
      "lark_personal_send",
      "lark_personal_reply",
      "lark_personal_receipt",
    ]);
    expect(await service.call("agent:one", "accounts", {})).toMatchObject([{ id: "account" }]);
  });
  it("persists sending before the protocol call and returns an ACK receipt", async () => {
    const { service, home, deliver } = await setup();
    deliver.mockImplementationOnce(async () => {
      expect(
        await readFile(path.join(home, "channels/lark-personal-tools/receipts.json"), "utf8"),
      ).toContain('"status":"sending"');
      return { messageId: "456" };
    });
    expect(await service.call("agent:one", "send", input)).toMatchObject({
      status: "sent",
      messageId: "456",
      requestId: "request",
      acknowledgement: "protocol",
    });
  });
  it("coalesces concurrent duplicate sends and rejects changed targets or body", async () => {
    const { service, deliver } = await setup();
    const results = await Promise.all([
      service.call("agent:one", "send", input),
      service.call("agent:one", "send", input),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect(deliver).toHaveBeenCalledTimes(1);
    await expect(
      service.call("agent:one", "send", { ...input, text: "different" }),
    ).rejects.toThrow("requestId");
    await expect(service.call("agent:one", "send", { ...input, chatId: "999" })).rejects.toThrow(
      "requestId",
    );
  });
  it("isolates receipt ownership by caller and does not resend after restart", async () => {
    const { service, home, host, deliver } = await setup();
    await service.call("agent:one", "send", input);
    const restored = new LarkPersonalTools(home, host);
    await restored.initialize();
    expect(
      await restored.call("agent:one", "receipt", {
        accountId: "account",
        accountVersion: 1,
        requestId: "request",
      }),
    ).toMatchObject({ status: "sent" });
    expect(
      await restored.call("agent:two", "receipt", {
        accountId: "account",
        accountVersion: 1,
        requestId: "request",
      }),
    ).toBeNull();
    await restored.call("agent:one", "send", input);
    expect(deliver).toHaveBeenCalledTimes(1);
  });
  it("retains unknown outcomes without disclosing protocol errors or resending", async () => {
    const { service, deliver } = await setup();
    deliver.mockRejectedValueOnce(new Error("secret-cookie"));
    const receipt = await service.call("agent:one", "send", input);
    expect(receipt).toMatchObject({ status: "unknown", messageId: null });
    expect(JSON.stringify(receipt)).not.toContain("secret-cookie");
    await service.call("agent:one", "send", input);
    expect(deliver).toHaveBeenCalledTimes(1);
  });
  it("preserves an acknowledged result in memory when the final ledger write fails", async () => {
    const { service, home, deliver } = await setup();
    deliver.mockImplementationOnce(async () => {
      const file = path.join(home, "channels/lark-personal-tools/receipts.json");
      await rm(file);
      await mkdir(file);
      return { messageId: "456" };
    });
    expect(await service.call("agent:one", "send", input)).toMatchObject({
      status: "sent",
      messageId: "456",
      error: expect.stringContaining("保存失败"),
    });
    expect(
      await service.call("agent:one", "receipt", {
        accountId: "account",
        accountVersion: 1,
        requestId: "request",
      }),
    ).toMatchObject({ status: "sent" });
    await service.call("agent:one", "send", input);
    expect(deliver).toHaveBeenCalledTimes(1);
  });
  it("retains failed pre-send results when their ledger write fails", async () => {
    const { service, home, prepare, deliver } = await setup();
    prepare.mockRejectedValueOnce(new Error("target not found"));
    await mkdir(path.join(home, "channels/lark-personal-tools/receipts.json"), { recursive: true });
    expect(await service.call("agent:one", "send", input)).toMatchObject({ status: "failed" });
    expect(await service.call("agent:one", "send", input)).toMatchObject({ status: "failed" });
    expect(deliver).not.toHaveBeenCalled();
  });
  it("preserves reservations created during another request's ledger write", async () => {
    const { service, prepare } = await setup();
    const original = privateFiles.writePrivateFileAtomic;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let releaseWrite!: () => void;
    const writing = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    vi.spyOn(privateFiles, "writePrivateFileAtomic").mockImplementationOnce(async (file, body) => {
      entered();
      await writing;
      return original(file, body);
    });
    const first = service.call("agent:one", "send", input);
    await started;
    const prepareOriginal = prepare.getMockImplementation()!;
    let releasePrepare!: () => void;
    const preparing = new Promise<void>((resolve) => {
      releasePrepare = resolve;
    });
    prepare.mockImplementationOnce(async () => {
      await preparing;
      return prepareOriginal();
    });
    const secondInput = { ...input, requestId: "second" };
    const second = service.call("agent:one", "send", secondInput);
    releaseWrite();
    await first;
    try {
      expect(
        await service.call("agent:one", "receipt", {
          accountId: "account",
          accountVersion: 1,
          requestId: "second",
        }),
      ).toMatchObject({ status: "sending" });
      await expect(
        service.call("agent:one", "send", { ...secondInput, text: "changed" }),
      ).rejects.toThrow("requestId");
    } finally {
      releasePrepare();
      await second;
    }
  });
  it("rejects changed payloads while the original request is still preparing", async () => {
    const { service, prepare } = await setup();
    const prepareOriginal = prepare.getMockImplementation()!;
    let proceed!: () => void;
    const gate = new Promise<void>((resolve) => {
      proceed = resolve;
    });
    prepare.mockImplementationOnce(async () => {
      await gate;
      return prepareOriginal();
    });
    const pending = service.call("agent:one", "send", input);
    await expect(service.call("agent:one", "send", { ...input, text: "changed" })).rejects.toThrow(
      "requestId",
    );
    proceed();
    await pending;
  });
  it("marks interrupted durable sending unknown when loading", async () => {
    const { service, home, host } = await setup();
    await service.call("agent:one", "send", input);
    const { writeFile } = await import("node:fs/promises");
    const file = path.join(home, "channels/lark-personal-tools/receipts.json");
    await writeFile(
      file,
      (await readFile(file, "utf8")).replace('"status":"sent"', '"status":"sending"'),
    );
    const restored = new LarkPersonalTools(home, host);
    await restored.initialize();
    expect(await restored.call("agent:one", "send", input)).toMatchObject({ status: "unknown" });
  });
  it("records pre-send failures and revalidates authority after persistence", async () => {
    const { service, deliver, recheck } = await setup();
    recheck.mockImplementationOnce(() => {
      throw new Error("expired secret");
    });
    expect(await service.call("agent:one", "send", input)).toMatchObject({ status: "failed" });
    expect(deliver).not.toHaveBeenCalled();
  });
  it("rejects missing versions, invalid IDs, empty text and unknown fields", async () => {
    const { service, prepare } = await setup();
    for (const patch of [
      { accountVersion: undefined },
      { chatId: "oc_bot" },
      { text: "  " },
      { token: "secret" },
      { mentions: [{ userId: "ou_bot", content: "Peer" }] },
    ]) {
      await expect(service.call("agent:one", "send", { ...input, ...patch })).rejects.toThrow();
    }
    expect(prepare).not.toHaveBeenCalled();
  });
  it("passes validated mentions and reply message to the host", async () => {
    const { service, prepare } = await setup();
    await service.call("agent:one", "reply", {
      ...input,
      messageId: "222",
      mentions: [{ userId: "789", content: "Peer" }],
    });
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: "222", mentions: [{ userId: "789", content: "Peer" }] }),
    );
  });
  it("refuses new work after stopping", async () => {
    const { service } = await setup();
    await service.close();
    await expect(service.call("agent:one", "send", input)).rejects.toThrow("stopped");
  });
});
