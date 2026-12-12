import { createServer } from "node:http";
import { createRequire } from "node:module";
import { WebSocket, WebSocketServer } from "ws";
import { expect, test } from "vitest";
import { attachHerdrTerminal } from "./terminal-bridge.js";

test("streams a real PTY over WebSocket, forwards input and applies resize", async () => {
  const require = createRequire(import.meta.url);
  const script = `
    const pty = require(${JSON.stringify(require.resolve("node-pty"))});
    const readline = require('node:readline');
    const terminal = pty.spawn('/bin/sh', ['-c', 'stty -echo; printf PTY_READY; while IFS= read -r line; do stty size; printf "INPUT:%s\\n" "$line"; done'], {cols:80,rows:24,env:process.env});
    terminal.onData(data => process.stdout.write(JSON.stringify({type:'terminal.frame',bytes:Buffer.from(data).toString('base64')})+'\\n'));
    readline.createInterface({input:process.stdin}).on('line', line => {const msg=JSON.parse(line); if(msg.type==='terminal.input') terminal.write(Buffer.from(msg.bytes,'base64').toString()); else terminal.resize(msg.cols,msg.rows);});
    process.on('SIGTERM', () => {terminal.kill();process.exit(0);});
  `;
  const http = createServer();
  const wss = new WebSocketServer({ server: http });
  let handle: ReturnType<typeof attachHerdrTerminal> | undefined;
  wss.on("connection", (socket) => {
    handle = attachHerdrTerminal({
      paneId: "owned-pane",
      command: process.execPath,
      args: ["-e", script],
      onFrame: (frame) => socket.send(JSON.stringify(frame)),
    });
    socket.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === "resize") void handle?.resize(msg.cols, msg.rows);
      else void handle?.write(msg.data);
    });
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const address = http.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
  let output = "";
  client.on("message", (raw) => {
    const frame = JSON.parse(raw.toString());
    if (frame.type === "output") output += frame.data;
  });
  try {
    await expect.poll(() => output).toContain("PTY_READY");
    client.send(JSON.stringify({ type: "resize", cols: 101, rows: 37 }));
    client.send(JSON.stringify({ type: "input", data: "hello-pty\r" }));
    await expect.poll(() => output).toContain("37 101");
    expect(output).toContain("INPUT:hello-pty");
  } finally {
    handle?.close();
    client.terminate();
    for (const socket of wss.clients) socket.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => http.close(() => resolve()));
  }
});

test("socket fallback preserves ANSI, maps keys and refuses unsupported resize", async () => {
  const requests: { method: string; params: Record<string, unknown> }[] = [];
  const frames: unknown[] = [];
  const bridge = attachHerdrTerminal({
    paneId: "owned",
    command: "/missing-herdr-fixture",
    onFrame: (frame) => frames.push(frame),
    fallbackPollMs: 10,
    client: {
      async request(method, params = {}) {
        requests.push({ method, params });
        return { read: { revision: 1, text: "\x1b[31mred\nline" } };
      },
    },
  });
  try {
    await expect
      .poll(() => frames)
      .toContainEqual(
        expect.objectContaining({ type: "output", data: "\x1b[2J\x1b[H\x1b[31mred\r\nline" }),
      );
    await bridge.write("\x03");
    await bridge.write("hi");
    await expect(bridge.resize(80, 24)).rejects.toThrow("resize");
    expect(requests).toContainEqual({
      method: "pane.send_keys",
      params: { pane_id: "owned", keys: ["ctrl+c"] },
    });
    expect(requests).toContainEqual({
      method: "pane.send_text",
      params: { pane_id: "owned", text: "hi" },
    });
  } finally {
    bridge.close();
  }
});

test("preserves UTF-8 split across base64 frames and flushes final NDJSON without a newline", async () => {
  const script = `const b=Buffer.from('你好'); for(const bytes of [b.subarray(0,1),b.subarray(1,4),b.subarray(4)])process.stdout.write(JSON.stringify({type:'terminal.frame',bytes:bytes.toString('base64')})+'\\n');process.stdout.write(JSON.stringify({type:'terminal.frame',bytes:Buffer.from('END').toString('base64')}));`;
  const frames: { type: string; data?: string }[] = [];
  const handle = attachHerdrTerminal({
    paneId: "owned",
    command: process.execPath,
    args: ["-e", script],
    onFrame: (frame) => frames.push(frame),
  });
  try {
    await expect.poll(() => frames.some((f) => f.type === "exit")).toBe(true);
    expect(
      frames
        .filter((f) => f.type === "output")
        .map((f) => f.data)
        .join(""),
    ).toBe("你好END");
  } finally {
    handle.close();
  }
});

test("observe is read-only and an explicitly closed bridge rejects input", async () => {
  const frames: unknown[] = [];
  const handle = attachHerdrTerminal({
    paneId: "owned",
    mode: "observe",
    command: "/missing-observe-fixture",
    onFrame: (frame) => frames.push(frame),
    client: {
      async request() {
        return { read: { text: "screen" } };
      },
    },
  });
  try {
    await expect
      .poll(() => frames)
      .toContainEqual({ type: "ready", transport: "herdr-socket-fallback" });
    await expect(handle.write("input")).rejects.toThrow("read-only");
    await expect(handle.resize(80, 24)).rejects.toThrow("read-only");
  } finally {
    handle.close();
  }
  await expect(handle.write("input")).rejects.toThrow("closed");
});
