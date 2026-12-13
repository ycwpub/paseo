import { expect, it } from "vitest";
import { createServer, createConnection } from "node:net";
import { once } from "node:events";
import { MeshContinuation } from "./continuation.js";
it.each(["same", "fresh"])(
  "requires a %s reset identity after the resume window expires",
  async (identity) => {
    const pin = `sha256:${"a".repeat(64)}`;
    let now = 1000,
      resumes = 0,
      closed = 0;
    const continuation = new MeshContinuation({
      nodeId: "node",
      principal: "alice",
      pin,
      sessionId: "session",
      now: () => now,
      resumeWindowMs: 100,
      authorizeForward: () => {},
      choosePath: () => ({
        id: "direct",
        nodeId: "node",
        pin,
        kind: "direct",
        rttMs: 0,
        queuedBytes: 0,
        ready: true,
        cooldownUntil: 0,
      }),
      port: {
        open: async () => ({
          nodeId: "node",
          pin,
          close: async () => {
            closed++;
          },
          resume: async (frame) => {
            resumes++;
            return { ...frame, nodeId: "node", pin, accepted: true };
          },
          forward: async () => null,
        }),
        reset: async () => ({ sessionId: identity === "same" ? "session" : "fresh", cursor: 0 }),
      },
    });
    now += 101;
    if (identity === "same") {
      await expect(continuation.recover()).rejects.toThrow(/fresh|identity/i);
      expect(continuation.state).toBe("suspended");
      expect(closed).toBe(1);
    } else expect(await continuation.recover()).toBe("connected");
    expect(resumes).toBe(0);
    await continuation.close();
  },
);
it("never falls back to reset after an invalid resume cursor", async () => {
  const pin = `sha256:${"a".repeat(64)}`;
  let resets = 0,
    closed = 0;
  const continuation = new MeshContinuation({
    nodeId: "node",
    principal: "alice",
    pin,
    sessionId: "session",
    authorizeForward: () => {},
    choosePath: () => ({
      id: "direct",
      nodeId: "node",
      pin,
      kind: "direct",
      rttMs: 0,
      queuedBytes: 0,
      ready: true,
      cooldownUntil: 0,
    }),
    port: {
      open: async () => ({
        nodeId: "node",
        pin,
        close: async () => {
          closed++;
        },
        resume: async (frame) => ({
          ...frame,
          cursor: frame.cursor + 1,
          nodeId: "node",
          pin,
          accepted: true,
        }),
        forward: async () => null,
      }),
      reset: async () => {
        resets++;
        return { sessionId: "fresh", cursor: 0 };
      },
    },
  });
  await expect(continuation.recover()).rejects.toThrow(/cursor/i);
  expect(resets).toBe(0);
  expect(closed).toBe(1);
  await continuation.close();
});

it("resumes on a new real socket without repeating a pending operation", async () => {
  const server = createServer((socket) =>
    socket.on("data", (data) => {
      const frame = JSON.parse(data.toString()) as { method: string; operationId?: string };
      socket.write(
        JSON.stringify({ resumed: frame.method === "resume", operationId: frame.operationId }) +
          "\n",
      );
    }),
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test socket");
  let resumed = 0;
  let resets = 0;
  let forwarded = 0;
  const path = {
    id: "direct",
    nodeId: "node",
    pin: `sha256:${"a".repeat(64)}`,
    kind: "direct" as const,
    rttMs: 0,
    queuedBytes: 0,
    ready: true,
    cooldownUntil: 0,
  };
  const sockets: ReturnType<typeof createConnection>[] = [];
  const continuation = new MeshContinuation({
    nodeId: "node",
    principal: "alice",
    pin: path.pin,
    sessionId: "session",
    now: () => 1000,
    choosePath: () => path,
    authorizeForward: () => {},
    port: {
      async open() {
        const socket = createConnection(address.port, "127.0.0.1");
        sockets.push(socket);
        await once(socket, "connect");
        return {
          nodeId: "node",
          pin: path.pin,
          close: async () => {
            socket.destroy();
          },
          resume: async (frame) => {
            socket.write(JSON.stringify({ method: "resume", ...frame }) + "\n");
            const [bytes] = await once(socket, "data");
            resumed++;
            return {
              ...frame,
              accepted: JSON.parse(bytes.toString()).resumed,
              nodeId: "node",
              pin: path.pin,
            };
          },
          forward: async (frame) => {
            forwarded++;
            socket.write(JSON.stringify({ method: "forward", ...frame }) + "\n");
            const [bytes] = await once(socket, "data");
            return JSON.parse(bytes.toString());
          },
        };
      },
      reset: async () => {
        resets++;
        return { sessionId: "fresh", cursor: 0 };
      },
    },
  });
  try {
    continuation.lost(12);
    expect(await continuation.recover()).toBe("connected");
    expect(resumed).toBe(1);
    expect(resets).toBe(0);
    expect(
      await continuation.forward({
        operationId: "pending",
        group: "group",
        term: 2,
        route: ["backup"],
        payload: { text: "continue" },
      }),
    ).toMatchObject({ operationId: "pending" });
    expect(forwarded).toBe(1);
    continuation.lost(13);
    expect(await continuation.recover()).toBe("connected");
    expect(resumed).toBe(2);
  } finally {
    await continuation.close();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
it("fails closed on identity changes and rejects overlapping recovery", async () => {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  let closed = 0;
  const pin = `sha256:${"a".repeat(64)}`;
  const continuation = new MeshContinuation({
    nodeId: "node",
    principal: "alice",
    pin,
    sessionId: "session",
    authorizeForward: () => {},
    choosePath: () => ({
      id: "path",
      nodeId: "node",
      pin,
      kind: "relay",
      rttMs: 1,
      queuedBytes: 0,
      ready: true,
      cooldownUntil: 0,
    }),
    port: {
      open: async () => {
        await ready;
        return {
          nodeId: "attacker",
          pin,
          close: async () => {
            closed++;
          },
          resume: async () => {
            throw new Error("must not resume");
          },
          forward: async () => null,
        };
      },
      reset: async () => {
        throw new Error("must not reset");
      },
    },
  });
  continuation.lost(1);
  const first = continuation.recover();
  await expect(continuation.recover()).rejects.toThrow(/recover/i);
  release();
  await expect(first).rejects.toThrow(/identity/i);
  expect(closed).toBe(1);
  await continuation.close();
});
it("retires pending operations on resume refusal and closes the replacement on reset failure", async () => {
  let reset = 0,
    closed = 0;
  const pin = `sha256:${"a".repeat(64)}`;
  const continuation = new MeshContinuation({
    nodeId: "node",
    principal: "alice",
    pin,
    sessionId: "session",
    authorizeForward: () => {},
    choosePath: () => ({
      id: "path",
      nodeId: "node",
      pin,
      kind: "direct",
      rttMs: 0,
      queuedBytes: 0,
      ready: true,
      cooldownUntil: 0,
    }),
    port: {
      open: async () => ({
        nodeId: "node",
        pin,
        close: async () => {
          closed++;
        },
        resume: async (frame) => ({ ...frame, nodeId: "node", pin, accepted: false }),
        forward: async () => null,
      }),
      reset: async () => {
        reset++;
        throw new Error("fresh handshake failed");
      },
    },
  });
  continuation.lost(10);
  await expect(continuation.recover()).rejects.toThrow(/handshake/i);
  expect(reset).toBe(1);
  expect(closed).toBe(1);
  expect(continuation.state).toBe("suspended");
  await continuation.close();
});
it("restores suspended state after old transport cleanup fails", async () => {
  const pin = `sha256:${"a".repeat(64)}`;
  const continuation = new MeshContinuation({
    nodeId: "node",
    principal: "alice",
    pin,
    sessionId: "session",
    authorizeForward: () => {},
    choosePath: () => ({
      id: "direct",
      nodeId: "node",
      pin,
      kind: "direct",
      rttMs: 0,
      queuedBytes: 0,
      ready: true,
      cooldownUntil: 0,
    }),
    port: {
      open: async () => ({
        nodeId: "node",
        pin,
        close: async () => {
          throw new Error("cleanup");
        },
        resume: async (frame) => ({ ...frame, nodeId: "node", pin, accepted: true }),
        forward: async () => null,
      }),
      reset: async () => ({ sessionId: "fresh", cursor: 0 }),
    },
  });
  await continuation.recover();
  continuation.lost(1);
  await expect(continuation.recover()).rejects.toThrow(/cleanup/);
  expect(continuation.state).toBe("suspended");
  await continuation.close();
});
it("does not credit an old pending result after a fresh-session reset", async () => {
  const pin = `sha256:${"a".repeat(64)}`;
  let resume = true;
  let release!: (v: unknown) => void;
  const continuation = new MeshContinuation({
    nodeId: "node",
    principal: "alice",
    pin,
    sessionId: "session",
    authorizeForward: () => {},
    choosePath: () => ({
      id: "direct",
      nodeId: "node",
      pin,
      kind: "direct",
      rttMs: 0,
      queuedBytes: 0,
      ready: true,
      cooldownUntil: 0,
    }),
    port: {
      open: async () => ({
        nodeId: "node",
        pin,
        close: async () => {},
        resume: async (frame) => ({ ...frame, nodeId: "node", pin, accepted: resume }),
        forward: () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      }),
      reset: async () => ({ sessionId: "fresh", cursor: 0 }),
    },
  });
  await continuation.recover();
  const result = continuation.forward({
    operationId: "effect",
    group: "group",
    term: 1,
    route: ["peer"],
    payload: {},
  });
  const rejected = expect(result).rejects.toThrow(/unknown/);
  continuation.lost(1);
  resume = false;
  await continuation.recover();
  release({ ok: true });
  await rejected;
  await continuation.close();
});
