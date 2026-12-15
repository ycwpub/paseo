import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { createDaemonTestContext } from "../test-utils/index.js";
import { loadPersistedConfigAsync } from "../persisted-config.js";
import { arkLaunchCommand } from "./ark-launch-command.js";

test("transport saves, launches, edits and removes an Ark binding in an isolated daemon", async () => {
  const ctx = await createDaemonTestContext({ mcpEnabled: false, relayEnabled: false });
  const keyName = "PASEO_ARK_E2E_KEY";
  const previous = process.env[keyName];
  process.env[keyName] = "isolated-fixture-secret";
  let requests = 0;
  const server = createServer(async (req, res) => {
    requests++;
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const probe = body.tool_choice?.name === "paseo_ark_probe";
    const reply = {
      id: `resp-${requests}`,
      model: "ep-daemon-test",
      content: probe ? "" : "PASEO_MODEL_CONNECTION_OK PASEO_ARK_TOOL_OK",
      calls: probe ? [{ id: "probe", name: "paseo_ark_probe", arguments: '{"value":"ok"}' }] : [],
      inputTokens: 10,
      outputTokens: 5,
      stop: probe ? "tool_calls" : "stop",
    };
    const output = [
      {
        type: "message",
        id: "message-test",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: reply.content, annotations: [] }],
      },
    ];
    const response = {
      id: reply.id,
      object: "response",
      model: reply.model,
      status: "completed",
      output,
      usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
    };
    if (body.stream) {
      res.setHeader("content-type", "text/event-stream");
      const event = (type: string, data: Record<string, unknown>) =>
        res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      event("response.created", { response: { ...response, status: "in_progress", output: [] } });
      event("response.output_item.added", { output_index: 0, item: output[0] });
      event("response.output_text.delta", {
        item_id: "message-test",
        output_index: 0,
        content_index: 0,
        delta: reply.content,
      });
      event("response.output_item.done", { output_index: 0, item: output[0] });
      event("response.completed", { response });
      res.end();
    } else {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(response));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const connection = {
    endpoint: "ep-daemon-test",
    api_key: keyName,
    base_url: `http://127.0.0.1:${port}/v3`,
    agents: ["codex"] as "codex"[],
    addTerminal: true,
  };
  try {
    expect(ctx.daemon.port).not.toBe(6767);
    const checked = await ctx.client.manageArkConnection({ action: "check", connection });
    expect(checked.diagnostic?.verified).toBe(false);
    expect(requests).toBe(0);
    const saved = await ctx.client.manageArkConnection({ action: "save", connection });
    expect(saved.saved).toBe(true);
    const id = Object.keys(saved.connections)[0]!;
    const disk = await readFile(path.join(ctx.daemon.paseoHome, "config.json"), "utf8");
    expect(disk).not.toContain("isolated-fixture-secret");
    expect(disk).toContain(keyName);
    const reread = await loadPersistedConfigAsync(ctx.daemon.paseoHome);
    expect(reread.daemon?.arkConnections?.[id]?.endpoint).toBe(connection.endpoint);
    const config = (await ctx.client.getDaemonConfig()).config;
    expect(config.providers[`${id}-codex`]).toBeDefined();
    expect(config.terminalProfiles?.some((entry) => entry.arkConnectionId === id)).toBe(true);
    const command = arkLaunchCommand(ctx.daemon.paseoHome, id, "codex");
    const output = await new Promise<string>((resolve, reject) => {
      const child = execFile(
        command[0]!,
        [
          ...command.slice(1),
          "--no-daemon",
          "exec",
          "--ephemeral",
          "--skip-git-repo-check",
          "--sandbox",
          "read-only",
          "--json",
          "Reply PASEO_ARK_TOOL_OK without tools",
        ],
        {
          cwd: ctx.daemon.paseoHome,
          env: { ...process.env, CODEX_HOME: ctx.daemon.paseoHome, RUST_LOG: "error" },
          timeout: 20000,
          maxBuffer: 1024 * 1024,
        },
        (error, stdout) => {
          if (error) {
            reject(error);
            return;
          }
          resolve(String(stdout));
        },
      );
      child.stdin?.end();
    });
    expect(output).toContain("PASEO_ARK_TOOL_OK");
    expect(
      (await readdir(path.join(ctx.daemon.paseoHome, "ark/runtime"))).filter(
        (name) => name !== ".ownership",
      ),
    ).toEqual([]);
    expect(await readdir(path.join(ctx.daemon.paseoHome, "ark/runtime/.ownership"))).toEqual([]);
    await ctx.client.manageArkConnection({
      action: "save",
      connection: { ...connection, id, name: "Renamed", addTerminal: false },
    });
    expect(
      (await ctx.client.getDaemonConfig()).config.terminalProfiles?.some(
        (entry) => entry.arkConnectionId === id,
      ),
    ).toBe(false);
    await ctx.client.manageArkConnection({ action: "remove", connectionId: id });
    const removed = (await ctx.client.getDaemonConfig()).config;
    expect(removed.arkConnections[id]).toBeUndefined();
    expect(removed.providers[`${id}-codex`]).toBeUndefined();
  } finally {
    if (previous === undefined) delete process.env[keyName];
    else process.env[keyName] = previous;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await ctx.cleanup();
  }
}, 60000);
