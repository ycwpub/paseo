import pino from "pino";
import { WebSocket } from "ws";
import { afterEach, expect, test, vi } from "vitest";
import {
  decodeHelperInstallFrame,
  encodeHelperInstallFrame,
  HelperInstallOpcode,
} from "@getpaseo/protocol/security/helper-install-frames";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "./test-utils/index.js";
import { WSOutboundMessageSchema, type SessionOutboundMessage } from "@getpaseo/protocol/messages";

type HelperResponse = Extract<
  SessionOutboundMessage,
  { type: `security.helper.${string}.response` }
>;

const runtime = vi.hoisted(() => ({
  write: vi.fn(),
  kill: vi.fn(async () => {}),
  onData: (_data: string) => {},
}));
vi.mock("./project-call-permissions/helper-install/runtime.js", async () => {
  const { HelperInstallService } =
    await import("./project-call-permissions/helper-install/service.js");
  return {
    createHelperInstallService: () =>
      new HelperInstallService({
        supported: () => true,
        inspect: async () => ({ ready: false, path: null, reason: "not installed" }),
        prepare: async () => ({
          directory: "/test",
          command: "/usr/bin/sudo",
          args: [],
          cleanup: async () => {},
        }),
        spawn: (_command, _args, callbacks) => {
          runtime.onData = callbacks.onData;
          return { write: runtime.write, kill: runtime.kill, resize: () => {} };
        },
      }),
  };
});

let daemon: TestPaseoDaemon | undefined;
const sockets: WebSocket[] = [];
afterEach(async () => {
  sockets.splice(0).forEach((socket) => socket.terminate());
  await daemon?.close();
  daemon = undefined;
});

async function request<T extends SessionOutboundMessage = SessionOutboundMessage>(
  socket: WebSocket,
  message: object,
  type: string,
): Promise<T> {
  const response = new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off("message", receive);
      reject(new Error(`Timeout: ${type}`));
    }, 10000);
    const receive = (data: Buffer, binary: boolean) => {
      if (binary) return;
      const parsed = WSOutboundMessageSchema.parse(JSON.parse(data.toString()));
      if (parsed.type === "session" && parsed.message.type === type) {
        clearTimeout(timeout);
        socket.off("message", receive);
        resolve(parsed.message as T);
      }
    };
    socket.on("message", receive);
  });
  socket.send(JSON.stringify(message));
  return response;
}

async function connect(clientId: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${daemon!.port}/ws`);
  sockets.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  await request(
    socket,
    { type: "hello", clientId, clientType: "browser", protocolVersion: 1 },
    "status",
  );
  return socket;
}

test("authorization is isolated by socket and malformed/password frames never reach logs", async () => {
  const logs: string[] = [];
  daemon = await createTestPaseoDaemon({
    logger: pino(
      { level: "trace" },
      {
        write: (chunk) => {
          logs.push(chunk);
        },
      },
    ),
  });
  const owner = await connect("helper-client");
  const otherSocket = await connect("helper-client");
  const otherClient = await connect("helper-other-client");
  const receivedOther: Buffer[] = [];
  otherSocket.on("message", (data, binary) => {
    if (binary) receivedOther.push(data as Buffer);
  });
  otherClient.on("message", (data, binary) => {
    if (binary) receivedOther.push(data as Buffer);
  });
  const rpc = (socket: WebSocket, operation: string, extra = {}) =>
    request<HelperResponse>(
      socket,
      {
        type: "session",
        message: { type: `security.helper.${operation}.request`, requestId: operation, ...extra },
      },
      `security.helper.${operation}.response`,
    );
  const start = await rpc(owner, "install");
  const taskId = start.payload.state!.task!.id;
  const otherStatus = await rpc(otherSocket, "status");
  expect(otherStatus.payload.state!.task).toBeNull();
  expect((await rpc(otherClient, "install")).payload.error).toContain("其他连接");
  expect((await rpc(otherSocket, "subscribe", { taskId })).payload.error).toContain("无权");
  expect((await rpc(owner, "subscribe", { taskId })).payload.error).toBeNull();
  const output = new Promise<Buffer>((resolve) =>
    owner.once("message", (data, binary) => {
      if (binary) resolve(data as Buffer);
    }),
  );
  runtime.onData("sudo prompt");
  expect(
    new TextDecoder().decode(decodeHelperInstallFrame(new Uint8Array(await output))!.payload),
  ).toBe("sudo prompt");
  const secret = "PASSWORD_DO_NOT_LOG_73591";
  otherSocket.send(
    encodeHelperInstallFrame({
      opcode: HelperInstallOpcode.Input,
      taskId,
      payload: new TextEncoder().encode(secret),
    }),
  );
  owner.send(Buffer.concat([Buffer.from([HelperInstallOpcode.Input]), Buffer.from(secret)]));
  owner.send(
    encodeHelperInstallFrame({
      opcode: HelperInstallOpcode.Input,
      taskId,
      payload: new TextEncoder().encode(secret),
    }),
  );
  await rpc(owner, "status"); // A response on the same socket proves preceding frames were processed.
  expect(runtime.write).toHaveBeenCalledExactlyOnceWith(secret);
  expect(logs.join("")).not.toContain(secret);
  expect(receivedOther).toHaveLength(0);
  owner.terminate();
  await vi.waitFor(() => expect(runtime.kill).toHaveBeenCalledOnce());
});
