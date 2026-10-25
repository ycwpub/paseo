import { describe, expect, test, vi } from "vitest";
import { HelperInstallClient } from "./helper-install-client.js";
import {
  encodeHelperInstallFrame,
  HelperInstallOpcode,
} from "@getpaseo/protocol/security/helper-install-frames";
const id = "a128d136-6bb9-4315-ad92-79ce339bc1b0";

describe("helper installation client", () => {
  test("sends authorization input as binary and has no replay", () => {
    const send = vi.fn();
    const client = new HelperInstallClient({ request: vi.fn(), sendBinary: send });
    client.input(id, "secret\n");
    expect(send.mock.calls[0][0]).toBeInstanceOf(Uint8Array);
    const receive = vi.fn();
    client.onOutput(id, receive);
    client.handleFrame(
      encodeHelperInstallFrame({
        opcode: HelperInstallOpcode.Output,
        taskId: id,
        payload: new TextEncoder().encode("prompt"),
      }),
    );
    expect(receive).toHaveBeenCalledWith(expect.any(Uint8Array));
    const later = vi.fn();
    client.onOutput(id, later);
    expect(later).not.toHaveBeenCalled();
    client.clear();
    client.handleFrame(
      encodeHelperInstallFrame({
        opcode: HelperInstallOpcode.Output,
        taskId: id,
        payload: new Uint8Array([1]),
      }),
    );
    expect(receive).toHaveBeenCalledOnce();
  });

  test("consumes malformed helper frames without falling into general JSON handling", () => {
    const client = new HelperInstallClient({ request: vi.fn(), sendBinary: vi.fn() });
    expect(client.handleFrame(new Uint8Array([HelperInstallOpcode.Output]))).toBe(true);
    expect(client.handleFrame(new Uint8Array([1, 2]))).toBe(false);
  });

  test("uses constrained RPCs without sending installation paths or commands", async () => {
    const request = vi.fn(async () => ({ state: { ready: false }, error: null }));
    const client = new HelperInstallClient({ request, sendBinary: vi.fn() });
    await client.start();
    expect(request).toHaveBeenCalledWith({ type: "security.helper.install.request" });
    await client.cancel(id);
    expect(request).toHaveBeenLastCalledWith({
      type: "security.helper.cancel.request",
      taskId: id,
    });
  });
});
