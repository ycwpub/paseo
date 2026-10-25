import { describe, expect, test, vi } from "vitest";
import { HelperInstallSession } from "./session.js";
import { HelperInstallService } from "./service.js";
import { HelperInstallOpcode } from "@getpaseo/protocol/security/helper-install-frames";

function fixture() {
  let allowed = true;
  const write = vi.fn();
  const kill = vi.fn(async () => {});
  const service = new HelperInstallService({
    supported: () => true,
    inspect: async () => ({ ready: false, path: null, reason: "missing" }),
    prepare: async () => ({
      directory: "/task",
      command: "sudo",
      args: [],
      cleanup: async () => {},
    }),
    spawn: () => ({ write, kill, resize: () => {} }),
  });
  const messages = vi.fn();
  const binary = vi.fn(async () => {});
  const session = new HelperInstallSession(service, () => allowed, messages, binary);
  return {
    session,
    service,
    write,
    kill,
    messages,
    revoke: () => {
      allowed = false;
    },
  };
}

describe("dedicated helper authorization session", () => {
  test("requires a transport owner and full Host management permission", async () => {
    const f = fixture();
    await f.session.handle({ type: "security.helper.install.request", requestId: "a" });
    expect(f.messages).not.toHaveBeenCalled();
    f.revoke();
    await f.session.handle({ type: "security.helper.install.request", requestId: "b" }, {});
    expect(f.messages.mock.calls[0]?.[1].payload.error).toContain("管理权限");
  });

  test("rejects another socket, and cancels immediately on owner detach", async () => {
    const f = fixture();
    const owner = {};
    await f.session.handle({ type: "security.helper.install.request", requestId: "a" }, owner);
    await Promise.resolve();
    const taskId = (await f.service.status(owner)).task!.id;
    await f.session.handle(
      { type: "security.helper.subscribe.request", requestId: "b", taskId },
      owner,
    );
    f.session.handleFrame(
      {
        opcode: HelperInstallOpcode.Input,
        taskId,
        payload: new TextEncoder().encode("password\n"),
      },
      {},
    );
    expect(f.write).not.toHaveBeenCalled();
    f.session.handleFrame(
      {
        opcode: HelperInstallOpcode.Input,
        taskId,
        payload: new TextEncoder().encode("password\n"),
      },
      owner,
    );
    expect(f.write).toHaveBeenCalledOnce();
    f.session.detach(owner);
    expect(f.kill).toHaveBeenCalledOnce();
  });

  test("revoked authorization rejects binary input and cancels its task", async () => {
    const f = fixture();
    const owner = {};
    await f.session.handle({ type: "security.helper.install.request", requestId: "a" }, owner);
    await Promise.resolve();
    const taskId = (await f.service.status(owner)).task!.id;
    await f.session.handle(
      { type: "security.helper.subscribe.request", requestId: "b", taskId },
      owner,
    );
    f.revoke();
    f.session.handleFrame(
      { opcode: HelperInstallOpcode.Input, taskId, payload: new TextEncoder().encode("secret") },
      owner,
    );
    expect(f.write).not.toHaveBeenCalled();
    expect(f.kill).toHaveBeenCalledOnce();
  });
});
