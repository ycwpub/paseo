import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LarkGroupToolEntrypoint } from "./group-entrypoint.js";
import { LarkSessionGroupTools } from "./group-tools.js";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
async function fixture() {
  const home = await mkdtemp(path.join(tmpdir(), "lark-group-entry-"));
  homes.push(home);
  let invocation = "first";
  const binding = {
    agentId: "agent",
    invocationId: invocation,
    botId: "bot",
    appId: "app",
    chatId: "chat",
    scope: "chat" as const,
    threadId: null,
    rootMessageId: null,
    enabled: true,
    allowSend: true,
  };
  const members = vi.fn(async () => [{ id: "ou_u", kind: "user" as const }]);
  const tools = new LarkSessionGroupTools({
    resolve: async (agentId, invocationId) => ({ ...binding, agentId, invocationId }),
    members,
    peers: async () => [],
    history: async () => ({ items: [], nextCursor: null }),
    message: async () => null,
    deliver: async () => ({ messageId: "sent" }),
  });
  const entry = new LarkGroupToolEntrypoint(home, {
    current: async (agentId, credential, requested) => {
      if (
        agentId !== "agent" ||
        credential !== "credential" ||
        (requested && requested !== invocation)
      )
        throw new Error("private credential material");
      return { invocationId: invocation, tools };
    },
  });
  await entry.start();
  return {
    home,
    entry,
    members,
    next: () => {
      invocation = "second";
    },
  };
}
describe("native Lark group CLI and MCP entrypoints", () => {
  it("authenticates every call, resolves the latest turn and rejects stale or injected authority", async () => {
    const f = await fixture();
    try {
      const call = (body: unknown, credential = "credential") =>
        fetch(f.entry.url!, {
          method: "POST",
          headers: { authorization: `Bearer ${credential}` },
          body: JSON.stringify(body),
        });
      expect(
        await (await call({ agentId: "agent", method: "members", params: {} })).json(),
      ).toEqual({ result: [{ id: "ou_u", kind: "user" }] });
      f.next();
      expect(
        (await call({ agentId: "agent", invocationId: "first", method: "members", params: {} }))
          .status,
      ).toBe(403);
      expect(
        (await call({ agentId: "agent", method: "members", params: {}, botId: "other" })).status,
      ).toBe(403);
      const denied = await call({ agentId: "agent", method: "members", params: {} }, "wrong");
      expect(await denied.text()).not.toContain("private credential");
      expect(f.members).toHaveBeenCalledTimes(1);
      expect(f.entry.launch(false)).toBeNull();
      expect(f.entry.launch(true)?.command).toBe(process.execPath);
      expect((await stat(f.entry.clientPath)).mode & 0o777).toBe(0o600);
    } finally {
      await f.entry.close();
    }
  });
  it("executes the generated CLI and stdio MCP client without installed module paths", async () => {
    const f = await fixture();
    try {
      const run = (args: string[], input?: string) =>
        new Promise<string>((resolve, reject) => {
          const child = spawn(process.execPath, [f.entry.clientPath, ...args], {
            env: { ...process.env, PASEO_AGENT_ID: "agent", PASEO_AGENT_IDENTITY: "credential" },
            stdio: ["pipe", "pipe", "pipe"],
          });
          let output = "";
          child.stdout.on("data", (chunk) => {
            output += String(chunk);
          });
          child.on("error", reject);
          child.on("close", (code) => {
            if (code !== 0) {
              reject(new Error(output));
              return;
            }
            resolve(output);
          });
          child.stdin.end(input);
        });
      expect(JSON.parse(await run(["members"]))).toEqual([{ id: "ou_u", kind: "user" }]);
      const output = await run(
        ["--stdio"],
        [
          JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
          JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
          JSON.stringify({
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: "lark_group_members", arguments: {} },
          }),
        ].join("\n") + "\n",
      );
      const rows = output
        .trim()
        .split("\n")
        .map((row) => JSON.parse(row));
      expect(
        rows.find((row) => row.id === 2).result.tools.map((tool: { name: string }) => tool.name),
      ).toContain("lark_group_reply");
      expect(rows.find((row) => row.id === 3).result.content[0].text).toContain("ou_u");
    } finally {
      await f.entry.close();
    }
  });
});
