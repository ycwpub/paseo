import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { createHash } from "node:crypto";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LarkPersonalToolEntrypoint, type LarkPersonalEntrypointHost } from "./entrypoint.js";

const readGate = vi.hoisted(() => ({
  next: undefined as { path: string; pause(): Promise<void> } | undefined,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...original,
    readFile: async (...args: Parameters<typeof original.readFile>) => {
      const contents = await original.readFile(...args);
      if (args[0] === readGate.next?.path) {
        const gate = readGate.next;
        readGate.next = undefined;
        await gate.pause();
      }
      return contents;
    },
  };
});

const homes: string[] = [];
const entries: Array<{ close(): Promise<void> }> = [];
const children = new Set<ChildProcessWithoutNullStreams>();
const methods = ["accounts", "chats", "contacts", "send", "reply", "receipt"];
const manifest = methods.map((method) => ({
  name: `lark_personal_${method}`,
  description: `Host-provided ${method} description`,
  inputSchema: { type: "object", properties: {} },
}));
afterEach(async () => {
  readGate.next = undefined;
  for (const child of children) child.kill("SIGKILL");
  await Promise.all(entries.splice(0).map((entry) => entry.close()));
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

async function fixture() {
  const home = await mkdtemp(path.join(tmpdir(), "lark-personal-entry-"));
  homes.push(home);
  const calls: Array<{ caller: string; method: string; params: Record<string, unknown> }> = [];
  const authentications: Array<{ agentId: string; credential: string }> = [];
  const host: LarkPersonalEntrypointHost = {
    authenticate: async (agentId: string, credential: string) => {
      authentications.push({ agentId, credential });
      if (agentId !== "agent" || credential !== "native-secret") {
        throw new Error(`private identity ${credential}`);
      }
      return "native:agent";
    },
    call: async (caller: string, method: string, params: Record<string, unknown>) => {
      calls.push({ caller, method, params });
      if (method === "list") return manifest;
      return { caller, method, params };
    },
  };
  const entry = new LarkPersonalToolEntrypoint(home, host);
  entries.push(entry);
  await entry.start();
  const directory = path.dirname(entry.clientPath);
  return { home, entry, directory, calls, authentications, host };
}

async function rpc(url: string, body: unknown, credential: string) {
  return fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${credential}` },
    body: JSON.stringify(body),
  });
}

interface RawHttpRequest {
  headers: Record<string, string>;
  parts: string[];
}
interface RawHttpResponse {
  status: number | undefined;
  body: string;
}
function rawHttp(url: string, input: RawHttpRequest): Promise<RawHttpResponse> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, { method: "POST", headers: input.headers }, (response) => {
      let body = "";
      response.on("data", (part) => {
        body += String(part);
      });
      response.once("end", () => resolve({ status: response.statusCode, body }));
      response.once("error", reject);
    });
    request.once("error", reject);
    request.setTimeout(2000, () => request.destroy(new Error("Test HTTP request timed out")));
    for (const part of input.parts) request.write(part);
    request.end();
  });
}

interface InvalidRequest {
  label: string;
  status: number;
  headers?: Record<string, string>;
  suffix?: string;
  method?: string;
  body?: string;
}

function launchClient(clientPath: string, args: string[], native: NodeJS.ProcessEnv = {}) {
  const env = { ...process.env };
  delete env.PASEO_AGENT_ID;
  delete env.PASEO_AGENT_IDENTITY;
  const child = spawn(process.execPath, [clientPath, ...args], {
    cwd: tmpdir(),
    env: { ...env, ...native },
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 4000,
    killSignal: "SIGKILL",
  });
  children.add(child);
  child.stdin.on("error", () => {});
  let stdout = "";
  let stderr = "";
  const closed = new Promise<{ code: number | null; stdout: string; stderr: string }>(
    (resolve, reject) => {
      child.stdout.on("data", (part) => {
        stdout += String(part);
      });
      child.stderr.on("data", (part) => {
        stderr += String(part);
      });
      child.once("error", reject);
      child.once("close", (code) => {
        children.delete(child);
        resolve({ code, stdout, stderr });
      });
    },
  );
  function output(pattern: RegExp): Promise<string> {
    if (pattern.test(stdout)) return Promise.resolve(stdout);
    return new Promise((resolve, reject) => {
      function check() {
        if (!pattern.test(stdout)) return;
        child.stdout.off("data", check);
        child.off("close", failed);
        resolve(stdout);
      }
      function failed() {
        child.stdout.off("data", check);
        reject(new Error("Client exited before expected response: " + stdout + stderr));
      }
      child.stdout.on("data", check);
      child.once("close", failed);
    });
  }
  return { child, closed, output };
}

async function runClient(
  clientPath: string,
  args: string[],
  input = "",
  native: NodeJS.ProcessEnv = {},
) {
  const running = launchClient(clientPath, args, native);
  running.child.stdin.end(input);
  return running.closed;
}

describe("Lark personal tool entrypoint", () => {
  it("publishes a private loopback endpoint and authenticates native HTTP calls", async () => {
    const f = await fixture();
    expect(f.entry.clientPath).toBe(
      path.join(f.home, "channels", "lark-personal-tools", "client.mjs"),
    );
    expect(new URL(f.entry.url!).hostname).toBe("127.0.0.1");
    expect(JSON.parse(await readFile(path.join(f.directory, "endpoint.json"), "utf8"))).toEqual({
      url: f.entry.url,
    });
    expect((await stat(f.entry.clientPath)).mode & 0o777).toBe(0o600);
    expect((await stat(path.join(f.directory, "endpoint.json"))).mode & 0o777).toBe(0o600);
    const response = await fetch(f.entry.url!, {
      method: "POST",
      headers: { authorization: "Bearer native-secret" },
      body: JSON.stringify({ agentId: "agent", method: "accounts", params: {} }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      result: { caller: "native:agent", method: "accounts", params: {} },
    });
    expect(f.authentications).toEqual([{ agentId: "agent", credential: "native-secret" }]);
    const url = f.entry.url!;
    await f.entry.close();
    expect(f.entry.url).toBeNull();
    await expect(stat(path.join(f.directory, "endpoint.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(fetch(url)).rejects.toThrow();
  });

  it("persists a private external token and re-reads it to revoke old credentials", async () => {
    const f = await fixture();
    const tokenPath = path.join(f.directory, "token.json");
    const { token, ownerId } = JSON.parse(await readFile(tokenPath, "utf8"));
    expect(token).toMatch(/^[a-f0-9]{64}$/u);
    expect(ownerId).toMatch(/^[a-f0-9-]{36}$/u);
    expect((await stat(tokenPath)).mode & 0o777).toBe(0o600);
    expect((await stat(f.directory)).mode & 0o777).toBe(0o700);
    const body = { method: "send", params: { text: "local test", requestId: "one" } };
    const caller = `external:${ownerId}`;
    expect(await (await rpc(f.entry.url!, body, token)).json()).toEqual({
      result: { caller, ...body },
    });
    expect(f.authentications).toEqual([]);
    expect(await readFile(f.entry.clientPath, "utf8")).not.toContain(token);
    expect(await readFile(path.join(f.directory, "endpoint.json"), "utf8")).not.toContain(token);
    await f.entry.close();
    const next = new LarkPersonalToolEntrypoint(f.home, f.host);
    entries.push(next);
    await next.start();
    expect(JSON.parse(await readFile(tokenPath, "utf8"))).toEqual({ token, ownerId });
    expect(await (await rpc(next.url!, body, token)).json()).toEqual({
      result: { caller, ...body },
    });
    const rotated = "a".repeat(64);
    await writeFile(tokenPath, JSON.stringify({ token: rotated, ownerId }));
    expect((await rpc(next.url!, body, token)).status).toBe(403);
    expect(await (await rpc(next.url!, body, rotated)).json()).toEqual({
      result: {
        caller,
        ...body,
      },
    });
    expect((await rpc(next.url!, { ...body, agentId: "agent" }, rotated)).status).toBe(403);
    expect((await rpc(next.url!, body, "native-secret")).status).toBe(403);
    expect(f.calls).toHaveLength(3);
  });

  it.each<InvalidRequest>([
    { label: "browser Origin", headers: { origin: "https://example.com" }, status: 403 },
    { label: "empty Origin", headers: { origin: "" }, status: 403 },
    { label: "wrong path", suffix: "other", status: 404 },
    { label: "query string", suffix: "?other=true", status: 404 },
    { label: "wrong method", method: "PUT", status: 405 },
    { label: "missing credential", headers: { authorization: "" }, status: 403 },
    { label: "wrong credential", headers: { authorization: "Bearer wrong-secret" }, status: 403 },
    { label: "invalid JSON", body: "{", status: 400 },
    {
      label: "unsupported tool",
      body: JSON.stringify({ agentId: "agent", method: "delete", params: {} }),
      status: 400,
    },
    {
      label: "non-object params",
      body: JSON.stringify({ agentId: "agent", method: "send", params: [] }),
      status: 400,
    },
    {
      label: "injected authority",
      body: JSON.stringify({ agentId: "agent", method: "send", params: {}, caller: "other" }),
      status: 400,
    },
    { label: "oversized body", body: "x".repeat(65537), status: 413 },
  ])("rejects $label before calling the host", async (input) => {
    const f = await fixture();
    const response = await fetch(f.entry.url! + (input.suffix ?? ""), {
      method: input.method ?? "POST",
      headers: { authorization: "Bearer native-secret", ...input.headers },
      body: input.body ?? JSON.stringify({ agentId: "agent", method: "accounts", params: {} }),
    });
    expect(response.status).toBe(input.status);
    const error = await response.text();
    expect(error).not.toContain("secret");
    expect(JSON.parse(error).error).toMatch(/Lark personal/);
    expect(f.calls).toEqual([]);
  });

  it("rejects a foreign HTTP Host before calling the host", async () => {
    const f = await fixture();
    const response = await rawHttp(f.entry.url!, {
      headers: { authorization: "Bearer native-secret", host: "example.com" },
      parts: [JSON.stringify({ agentId: "agent", method: "accounts", params: {} })],
    });
    expect(response.status).toBe(403);
    expect(JSON.parse(response.body).error).toMatch(/loopback Host/);
    expect(f.calls).toEqual([]);
  });

  it("sanitizes host failures and gives actionable authentication errors", async () => {
    const f = await fixture();
    const body = { agentId: "agent", method: "accounts", params: {} };
    const denied = await rpc(f.entry.url!, body, "wrong-secret");
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({
      error:
        "Lark personal authentication failed. Check the native agent identity or token.json; restart the client after token rotation.",
    });
    f.host.call = async () => {
      throw new Error("native-secret private upstream token");
    };
    const failed = await rpc(f.entry.url!, body, "native-secret");
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({
      error:
        "Lark personal tool unavailable. Check account access and tool parameters; use list to inspect supported tools.",
    });
  });

  it("runs the self-contained CLI with native or external identity for list and send", async () => {
    const f = await fixture();
    const external = await runClient(f.entry.clientPath, ["list"]);
    expect(external).toEqual({ code: 0, stdout: JSON.stringify(manifest) + "\n", stderr: "" });
    const { ownerId } = JSON.parse(await readFile(path.join(f.directory, "token.json"), "utf8"));
    expect(f.calls).toEqual([
      {
        caller: `external:${ownerId}`,
        method: "list",
        params: {},
      },
    ]);
    const params = { text: "isolated test", requestId: "cli-one", accountVersion: 2 };
    const native = await runClient(f.entry.clientPath, ["send", JSON.stringify(params)], "", {
      PASEO_AGENT_ID: "agent",
      PASEO_AGENT_IDENTITY: "native-secret",
    });
    expect(native).toEqual({
      code: 0,
      stdout: JSON.stringify({ caller: "native:agent", method: "send", params }) + "\n",
      stderr: "",
    });
    expect(f.authentications).toEqual([{ agentId: "agent", credential: "native-secret" }]);
  });

  it("rotates the external token through the CLI without printing it or needing the server", async () => {
    const f = await fixture();
    const tokenPath = path.join(f.directory, "token.json");
    const { token: before, ownerId } = JSON.parse(await readFile(tokenPath, "utf8"));
    const body = { method: "send", params: { requestId: "stable-receipt" } };
    const previous = await (await rpc(f.entry.url!, body, before)).json();
    const rotated = await runClient(f.entry.clientPath, ["--rotate-token"]);
    expect(rotated).toEqual({ code: 0, stdout: '{"rotated":true}\n', stderr: "" });
    const { token: after, ownerId: rotatedOwner } = JSON.parse(await readFile(tokenPath, "utf8"));
    expect(rotatedOwner).toBe(ownerId);
    expect(after).toMatch(/^[a-f0-9]{64}$/u);
    expect(after).not.toBe(before);
    expect((await stat(tokenPath)).mode & 0o777).toBe(0o600);
    expect(await (await rpc(f.entry.url!, body, after)).json()).toEqual(previous);
    expect((await rpc(f.entry.url!, { method: "list", params: {} }, before)).status).toBe(403);
    expect(await (await rpc(f.entry.url!, { method: "list", params: {} }, after)).json()).toEqual({
      result: manifest,
    });
    await f.entry.close();
    expect(await runClient(f.entry.clientPath, ["--rotate-token"])).toEqual(rotated);
    expect(JSON.parse(await readFile(tokenPath, "utf8")).token).not.toBe(after);
    expect(JSON.parse(await readFile(tokenPath, "utf8")).ownerId).toBe(ownerId);
  });

  it.each(["startup", "rotation"])(
    "preserves a legacy token-only identity during %s without a startup rewrite",
    async (operation) => {
      const f = await fixture();
      await f.entry.close();
      const token = "b".repeat(64);
      const ownerId = createHash("sha256").update(token).digest("hex");
      const tokenPath = path.join(f.directory, "token.json");
      await writeFile(tokenPath, JSON.stringify({ token }));
      if (operation === "rotation") {
        expect(await runClient(f.entry.clientPath, ["--rotate-token"])).toEqual({
          code: 0,
          stdout: '{"rotated":true}\n',
          stderr: "",
        });
      }
      const next = new LarkPersonalToolEntrypoint(f.home, f.host);
      entries.push(next);
      await next.start();
      const migrated = JSON.parse(await readFile(tokenPath, "utf8"));
      if (operation === "startup") expect(migrated).toEqual({ token });
      else expect(migrated.ownerId).toBe(ownerId);
      const body = { method: "receipt", params: { requestId: "legacy-receipt" } };
      expect(await (await rpc(next.url!, body, migrated.token)).json()).toEqual({
        result: { caller: `external:${ownerId}`, ...body },
      });
      expect(await runClient(next.clientPath, ["--rotate-token"])).toEqual({
        code: 0,
        stdout: '{"rotated":true}\n',
        stderr: "",
      });
      const rotated = JSON.parse(await readFile(tokenPath, "utf8"));
      expect(rotated.ownerId).toBe(ownerId);
      expect((await rpc(next.url!, body, migrated.token)).status).toBe(403);
      expect(await (await rpc(next.url!, body, rotated.token)).json()).toEqual({
        result: { caller: `external:${ownerId}`, ...body },
      });
    },
  );

  it("never overwrites a successful rotation after a gated legacy startup read", async () => {
    const f = await fixture();
    await f.entry.close();
    const tokenPath = path.join(f.directory, "token.json");
    const token = "c".repeat(64);
    const ownerId = createHash("sha256").update(token).digest("hex");
    await writeFile(tokenPath, JSON.stringify({ token }));
    let entered!: () => void;
    let release!: () => void;
    const captured = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    readGate.next = {
      path: tokenPath,
      pause: () => {
        entered();
        return pending;
      },
    };
    const next = new LarkPersonalToolEntrypoint(f.home, f.host);
    entries.push(next);
    const starting = next.start();
    await captured;
    let rotated!: { token: string; ownerId: string };
    try {
      expect(await runClient(f.entry.clientPath, ["--rotate-token"])).toEqual({
        code: 0,
        stdout: '{"rotated":true}\n',
        stderr: "",
      });
      rotated = JSON.parse(await readFile(tokenPath, "utf8"));
      expect(rotated.token).not.toBe(token);
      expect(rotated.ownerId).toBe(ownerId);
    } finally {
      release();
    }
    await starting;
    expect(JSON.parse(await readFile(tokenPath, "utf8"))).toEqual(rotated);
    const body = { method: "receipt", params: { requestId: "rotation-race" } };
    expect((await rpc(next.url!, body, token)).status).toBe(403);
    expect(await (await rpc(next.url!, body, rotated.token)).json()).toEqual({
      result: { caller: `external:${ownerId}`, ...body },
    });
  });

  it.each([
    {
      label: "bad native identity",
      args: ["list"],
      native: { PASEO_AGENT_ID: "agent", PASEO_AGENT_IDENTITY: "wrong-secret" },
    },
    { label: "partial native identity", args: ["list"], native: { PASEO_AGENT_ID: "agent" } },
    { label: "malformed CLI JSON", args: ["send", "private-secret{"], native: {} },
  ])(
    "reports sanitized CLI errors for $label without falling back to external auth",
    async ({ args, native }) => {
      const f = await fixture();
      const denied = await runClient(f.entry.clientPath, args, "", native);
      expect(denied.code).toBe(1);
      expect(denied.stdout).toBe("");
      expect(denied.stderr).toMatch(/Lark personal/);
      expect(denied.stderr).not.toContain("secret");
      expect(f.calls).toEqual([]);
    },
  );

  it.each(["external", "native"])(
    "serves the host manifest and six tools through spawned %s stdio MCP",
    async (identity) => {
      const f = await fixture();
      const native =
        identity === "native"
          ? {
              PASEO_AGENT_ID: "agent",
              PASEO_AGENT_IDENTITY: "native-secret",
            }
          : {};
      const { ownerId } = JSON.parse(await readFile(path.join(f.directory, "token.json"), "utf8"));
      const caller = identity === "native" ? "native:agent" : `external:${ownerId}`;
      const requests = [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          },
        },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "ping" },
        { jsonrpc: "2.0", id: 3, method: "tools/list" },
        ...methods.map((method, index) => ({
          jsonrpc: "2.0",
          id: index + 4,
          method: "tools/call",
          params: { name: `lark_personal_${method}`, arguments: { requestId: `mcp-${method}` } },
        })),
      ];
      const output = await runClient(
        f.entry.clientPath,
        ["--stdio"],
        requests.map((row) => JSON.stringify(row)).join("\n") + "\n",
        native,
      );
      expect(output.code).toBe(0);
      expect(output.stderr).toBe("");
      expect(
        output.stdout
          .trim()
          .split("\n")
          .map((row) => JSON.parse(row))
          .sort((a, b) => a.id - b.id),
      ).toEqual([
        {
          jsonrpc: "2.0",
          id: 1,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: "paseo-lark-personal", version: "1" },
          },
        },
        { jsonrpc: "2.0", id: 2, result: {} },
        { jsonrpc: "2.0", id: 3, result: { tools: manifest } },
        ...methods.map((method, index) => ({
          jsonrpc: "2.0",
          id: index + 4,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({ caller, method, params: { requestId: `mcp-${method}` } }),
              },
            ],
          },
        })),
      ]);
      expect(f.calls).toHaveLength(methods.length + 1);
      expect(f.calls).toEqual(
        expect.arrayContaining([
          { caller, method: "list", params: {} },
          ...methods.map((method) => ({ caller, method, params: { requestId: `mcp-${method}` } })),
        ]),
      );
    },
  );

  it("rejects invalid MCP requests and tool names without passing them to the host", async () => {
    const f = await fixture();
    const requests = [
      "private-secret{",
      "null",
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "unknown" }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "lark_personal_list" },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "lark_group_send" },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "lark_personal_send", arguments: [] },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "lark_personal_send", arguments: null },
      }),
    ];
    const output = await runClient(f.entry.clientPath, ["--stdio"], requests.join("\n") + "\n");
    expect(output.code).toBe(0);
    expect(output.stderr).toBe("");
    const rows = output.stdout
      .trim()
      .split("\n")
      .map((row) => JSON.parse(row))
      .sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
    expect(rows.map((row) => ({ id: row.id, code: row.error.code }))).toEqual([
      { id: null, code: -32700 },
      { id: null, code: -32600 },
      { id: 1, code: -32601 },
      { id: 2, code: -32602 },
      { id: 3, code: -32602 },
      { id: 4, code: -32602 },
      { id: 5, code: -32602 },
    ]);
    expect(output.stdout).not.toContain("secret");
    expect(f.calls).toEqual([]);
  });

  it("reports MCP authentication failures as sanitized list errors and tool failures", async () => {
    const f = await fixture();
    const output = await runClient(
      f.entry.clientPath,
      ["--stdio"],
      [
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "lark_personal_send", arguments: {} },
        },
      ]
        .map((row) => JSON.stringify(row))
        .join("\n") + "\n",
      {
        PASEO_AGENT_ID: "agent",
        PASEO_AGENT_IDENTITY: "wrong-secret",
      },
    );
    expect(output.code).toBe(0);
    expect(output.stderr).toBe("");
    const rows = output.stdout
      .trim()
      .split("\n")
      .map((row) => JSON.parse(row))
      .sort((a, b) => a.id - b.id);
    expect(rows[0]).toMatchObject({ jsonrpc: "2.0", id: 1, error: { code: -32000 } });
    expect(rows[0].error.message).toMatch(/authentication failed/);
    expect(rows[1]).toMatchObject({ jsonrpc: "2.0", id: 2, result: { isError: true } });
    expect(rows[1].result.content[0].text).toMatch(/authentication failed/);
    expect(output.stdout).not.toContain("secret");
    expect(f.calls).toEqual([]);
  });

  it("accepts exactly 64KB and rejects chunked bodies over the limit", async () => {
    const f = await fixture();
    const prefix = JSON.stringify({ agentId: "agent", method: "send", params: { text: "" } });
    const body = JSON.stringify({
      agentId: "agent",
      method: "send",
      params: { text: "x".repeat(65536 - Buffer.byteLength(prefix)) },
    });
    expect(Buffer.byteLength(body)).toBe(65536);
    expect(
      (
        await fetch(f.entry.url!, {
          method: "POST",
          headers: { authorization: "Bearer native-secret" },
          body,
        })
      ).status,
    ).toBe(200);
    const response = await rawHttp(f.entry.url!, {
      headers: { authorization: "Bearer native-secret", "transfer-encoding": "chunked" },
      parts: ["x".repeat(32768), "x".repeat(32769)],
    });
    expect(response.status).toBe(413);
    expect(JSON.parse(response.body).error).toMatch(/64KB/);
    expect(f.calls).toHaveLength(1);
  });

  it("keeps shutdown terminal and idempotent even when startup is in progress", async () => {
    const f = await fixture();
    expect(f.entry.start()).toBe(f.entry.start());
    await Promise.all([f.entry.close(), f.entry.close()]);
    await expect(f.entry.start()).rejects.toThrow(/closed/);
    const next = new LarkPersonalToolEntrypoint(f.home, f.host);
    entries.push(next);
    const starting = next.start();
    const outcome = starting.then(
      () => "started",
      () => "closed",
    );
    await next.close();
    await outcome;
    expect(next.url).toBeNull();
    await expect(stat(path.join(f.directory, "endpoint.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(next.start()).rejects.toThrow(/closed/);
  });

  it("does not dispatch a request whose authentication finishes after shutdown", async () => {
    const f = await fixture();
    let authenticated!: (caller: string) => void;
    let entered!: () => void;
    const enteredAuthentication = new Promise<void>((resolve) => {
      entered = resolve;
    });
    f.host.authenticate = async () => {
      entered();
      return new Promise<string>((resolve) => {
        authenticated = resolve;
      });
    };
    const response = rpc(
      f.entry.url!,
      { agentId: "agent", method: "send", params: {} },
      "native-secret",
    ).catch(() => null);
    await enteredAuthentication;
    await f.entry.close();
    authenticated("native:agent");
    await response;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(f.calls).toEqual([]);
  });

  it("cleans up a listener after publication fails and sanitizes startup errors", async () => {
    const f = await fixture();
    await f.entry.close();
    await rm(f.entry.clientPath);
    await mkdir(f.entry.clientPath);
    const next = new LarkPersonalToolEntrypoint(f.home, f.host);
    entries.push(next);
    await expect(next.start()).rejects.toThrow(
      "Lark personal entrypoint could not start. Check access to channels/lark-personal-tools and token.json.",
    );
    expect(next.url).toBeNull();
    await expect(stat(path.join(f.directory, "endpoint.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("fails closed on a damaged token without silently replacing it", async () => {
    const f = await fixture();
    const tokenPath = path.join(f.directory, "token.json");
    await writeFile(tokenPath, "private-secret{");
    expect((await rpc(f.entry.url!, { method: "list", params: {} }, "wrong-secret")).status).toBe(
      403,
    );
    const output = await runClient(f.entry.clientPath, ["list"]);
    expect(output.code).toBe(1);
    expect(output.stderr).toMatch(/authentication failed/);
    expect(output.stderr).not.toContain("secret");
    await f.entry.close();
    const next = new LarkPersonalToolEntrypoint(f.home, f.host);
    entries.push(next);
    await expect(next.start()).rejects.toThrow(
      "Lark personal entrypoint could not start. Check access to channels/lark-personal-tools and token.json.",
    );
    expect(await readFile(tokenPath, "utf8")).toBe("private-secret{");
    expect(next.url).toBeNull();
    expect(f.calls).toEqual([]);
  });

  it.each(["localhost", "fragment", "credentials"])(
    "refuses a %s endpoint in the generated client",
    async (kind) => {
      const f = await fixture();
      const url = new URL(f.entry.url!);
      if (kind === "localhost") url.hostname = "localhost";
      if (kind === "fragment") url.hash = "private-secret";
      if (kind === "credentials") url.username = "private-secret";
      await writeFile(path.join(f.directory, "endpoint.json"), JSON.stringify({ url: url.href }));
      const output = await runClient(f.entry.clientPath, ["list"]);
      expect(output.code).toBe(1);
      expect(output.stdout).toBe("");
      expect(output.stderr).toBe(
        "Lark personal endpoint invalid. Start the entrypoint to publish a loopback URL in endpoint.json.\n",
      );
      expect(f.calls).toEqual([]);
    },
  );

  it("closes sockets without waiting for a host call that cannot be cancelled", async () => {
    const f = await fixture();
    let finish!: () => void;
    let entered!: () => void;
    const enteredCall = new Promise<void>((resolve) => {
      entered = resolve;
    });
    f.host.call = async () => {
      entered();
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return [];
    };
    const response = rpc(
      f.entry.url!,
      { agentId: "agent", method: "send", params: {} },
      "native-secret",
    ).catch(() => null);
    await enteredCall;
    await f.entry.close();
    await response;
    finish();
    const output = await runClient(f.entry.clientPath, ["list"]);
    expect(output.code).toBe(1);
    expect(output.stdout).toBe("");
    expect(output.stderr).toMatch(/Lark personal tool unavailable/);
  });

  it.each(["2024-11-05", "2025-03-26", "2025-06-18", "private-secret-version"])(
    "negotiates supported MCP protocol version %s",
    async (version) => {
      const f = await fixture();
      const output = await runClient(
        f.entry.clientPath,
        ["--stdio"],
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: version,
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          },
        }) + "\n",
      );
      expect(output.code).toBe(0);
      expect(output.stderr).toBe("");
      expect(JSON.parse(output.stdout).result.protocolVersion).toBe(
        version === "private-secret-version" ? "2025-06-18" : version,
      );
      expect(output.stdout).not.toContain("private-secret");
    },
  );

  it.each(
    [
      undefined,
      null,
      [],
      {},
      { protocolVersion: 123 },
      { protocolVersion: "" },
      { protocolVersion: "2025-06-18", capabilities: [] },
      { protocolVersion: "2025-06-18", clientInfo: { name: 1, version: "1" } },
      { protocolVersion: "2025-06-18" },
      { protocolVersion: "2025-06-18", capabilities: {} },
      { protocolVersion: "2025-06-18", clientInfo: { name: "test", version: "1" } },
      { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: [] },
      { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: 1 } },
    ].map((params) => ({ params })),
  )("rejects malformed initialize params $params", async ({ params }) => {
    const f = await fixture();
    const output = await runClient(
      f.entry.clientPath,
      ["--stdio"],
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params }) + "\n",
    );
    expect(output.code).toBe(0);
    expect(JSON.parse(output.stdout)).toMatchObject({ id: 1, error: { code: -32602 } });
    expect(output.stderr).toBe("");
    expect(f.calls).toEqual([]);
  });

  it.each(["terminated", "unterminated", "multibyte"])(
    "rejects a %s stdio frame over 64KB before EOF",
    async (kind) => {
      const f = await fixture();
      const running = launchClient(f.entry.clientPath, ["--stdio"]);
      const frame = kind === "multibyte" ? "é".repeat(32769) : "private-secret" + "x".repeat(65537);
      running.child.stdin.write(frame.slice(0, 16000));
      running.child.stdin.write(frame.slice(16000) + (kind === "terminated" ? "\n" : ""));
      const output = await running.closed;
      expect(output.code).toBe(1);
      expect(output.stderr).toBe("");
      expect(JSON.parse(output.stdout)).toEqual({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32600,
          message: "Lark personal MCP frame too large. Limit each JSON line to 64KB.",
        },
      });
      expect(output.stdout).not.toContain("private-secret");
      expect(f.calls).toEqual([]);
    },
  );

  it("accepts exactly 64KB stdio frames and bounds each frame independently", async () => {
    const f = await fixture();
    const prefix = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", padding: "" });
    const frame = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "ping",
      padding: "x".repeat(65536 - Buffer.byteLength(prefix)),
    });
    expect(Buffer.byteLength(frame)).toBe(65536);
    const output = await runClient(f.entry.clientPath, ["--stdio"], frame + "\n" + frame);
    expect(output).toEqual({
      code: 0,
      stderr: "",
      stdout: '{"jsonrpc":"2.0","id":1,"result":{}}\n'.repeat(2),
    });
  });

  it("responds to ping and cancellation while a delivered send is pending, without undoing it", async () => {
    const f = await fixture();
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const receipts = new Map<string, { status: string; requestId: string }>();
    f.host.call = async (caller, method, params) => {
      f.calls.push({ caller, method, params });
      if (method === "send") {
        receipts.set(String(params.requestId), {
          status: "sent",
          requestId: String(params.requestId),
        });
        entered();
        await pending;
        return receipts.get(String(params.requestId));
      }
      return receipts.get(String(params.requestId));
    };
    const running = launchClient(f.entry.clientPath, ["--stdio"]);
    running.child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: "slow",
        method: "tools/call",
        params: { name: "lark_personal_send", arguments: { requestId: "delivered" } },
      }) + "\n",
    );
    await started;
    running.child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id: "ping", method: "ping" }) + "\n",
    );
    await running.output(/"id":"ping","result":\{\}/);
    running.child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: "slow", reason: "private-secret" },
      }) + "\n",
    );
    await running.output(/"id":"slow","error":\{"code":-32800/);
    running.child.stdin.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: "receipt",
        method: "tools/call",
        params: { name: "lark_personal_receipt", arguments: { requestId: "delivered" } },
      }) + "\n",
    );
    try {
      const output = await running.closed;
      expect(output.code).toBe(0);
      expect(output.stderr).toBe("");
      expect(output.stdout).not.toContain("private-secret");
      const rows = output.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(rows.find((row) => row.id === "slow").error.message).toMatch(
        /receipt before retrying/,
      );
      expect(JSON.parse(rows.find((row) => row.id === "receipt").result.content[0].text)).toEqual({
        status: "sent",
        requestId: "delivered",
      });
      expect(f.calls.map((call) => call.method)).toEqual(["send", "receipt"]);
      expect(f.calls[0].caller).toBe(f.calls[1].caller);
    } finally {
      release();
    }
  });

  it("aborts the pending HTTP fetch for exactly the cancelled request ID", async () => {
    const f = await fixture();
    let entered!: () => void;
    let disconnected!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const aborted = new Promise<void>((resolve) => {
      disconnected = resolve;
    });
    const server = createServer((request, response) => {
      request.resume();
      response.once("close", disconnected);
      request.once("end", entered);
    });
    entries.push({
      close: () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test listener missing");
    await writeFile(
      path.join(f.directory, "endpoint.json"),
      JSON.stringify({ url: `http://127.0.0.1:${address.port}/` }),
    );
    const running = launchClient(f.entry.clientPath, ["--stdio"]);
    running.child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }) + "\n",
    );
    await started;
    running.child.stdin.write(
      [
        { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: "7" } },
        { jsonrpc: "2.0", id: "before-cancel", method: "ping" },
      ]
        .map((row) => JSON.stringify(row))
        .join("\n") + "\n",
    );
    expect(await running.output(/"id":"before-cancel","result":\{\}/)).not.toContain('"id":7,');
    running.child.stdin.write(
      [
        {
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: { requestId: 7, reason: "private-secret" },
        },
        { jsonrpc: "2.0", id: 8, method: "ping" },
      ]
        .map((row) => JSON.stringify(row))
        .join("\n") + "\n",
    );
    await running.output(/"id":7,"error":\{"code":-32800/);
    await aborted;
    running.child.stdin.end();
    const output = await running.closed;
    expect(output.code).toBe(0);
    expect(output.stderr).toBe("");
    expect(output.stdout).not.toContain("private-secret");
    expect(output.stdout).toContain('"id":8,"result":{}');
  });

  it("bounds inflight calls, rejects duplicate IDs, and leaves control requests responsive", async () => {
    const f = await fixture();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.host.call = async (caller, method, params) => {
      f.calls.push({ caller, method, params });
      await pending;
      return manifest;
    };
    const running = launchClient(f.entry.clientPath, ["--stdio"]);
    running.child.stdin.write(
      [
        ...Array.from({ length: 33 }, (_, id) => ({ jsonrpc: "2.0", id, method: "tools/list" })),
        { jsonrpc: "2.0", id: 0, method: "tools/list" },
        { jsonrpc: "2.0", id: "control", method: "ping" },
      ]
        .map((row) => JSON.stringify(row))
        .join("\n") + "\n",
    );
    try {
      await running.output(/"id":"control","result":\{\}/);
      running.child.stdin.end();
    } finally {
      release();
    }
    const output = await running.closed;
    expect(output.code).toBe(0);
    expect(output.stderr).toBe("");
    const rows = output.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(rows.find((row) => row.id === 32)).toMatchObject({
      error: { code: -32000, message: expect.stringMatching(/Too many.*32/) },
    });
    expect(rows.find((row) => row.id === 0 && row.error)).toMatchObject({
      error: { code: -32600, message: expect.stringMatching(/already pending/) },
    });
    expect(f.calls).toHaveLength(32);
    expect(rows.filter((row) => row.result?.tools)).toHaveLength(32);
  });

  it("does not dispatch a cancelled request or tool-shaped notifications", async () => {
    const f = await fixture();
    const output = await runClient(
      f.entry.clientPath,
      ["--stdio"],
      [
        {
          jsonrpc: "2.0",
          id: "cancel-before-send",
          method: "tools/call",
          params: { name: "lark_personal_send", arguments: { requestId: "no-send" } },
        },
        {
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: { requestId: "cancel-before-send" },
        },
        { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: {} } },
        {
          jsonrpc: "2.0",
          method: "tools/call",
          params: { name: "lark_personal_send", arguments: {} },
        },
      ]
        .map((row) => JSON.stringify(row))
        .join("\n") + "\n",
    );
    expect(output.code).toBe(0);
    expect(output.stderr).toBe("");
    expect(JSON.parse(output.stdout)).toMatchObject({
      id: "cancel-before-send",
      error: { code: -32800 },
    });
    expect(f.calls).toEqual([]);
  });

  it.each(["CLI", "stdio"])(
    "handles a closed %s stdout pipe silently without hanging",
    async (mode) => {
      const f = await fixture();
      let entered!: () => void;
      let release!: () => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      f.host.call = async () => {
        entered();
        await pending;
        return manifest;
      };
      const running = launchClient(f.entry.clientPath, mode === "CLI" ? ["list"] : ["--stdio"]);
      if (mode === "stdio")
        running.child.stdin.write(
          JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n",
        );
      await started;
      await new Promise<void>((resolve) => {
        running.child.stdout.once("close", resolve);
        running.child.stdout.destroy();
      });
      if (mode === "CLI") release();
      else
        running.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }) + "\n");
      try {
        const output = await running.closed;
        expect(output.code).toBe(0);
        expect(output.stderr).toBe("");
        expect(output.stdout).toBe("");
      } finally {
        release();
      }
    },
  );
});
