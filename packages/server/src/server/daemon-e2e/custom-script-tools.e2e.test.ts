import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { SessionAuthorization } from "../authorization/index.js";

test("saves, runs and deletes scripts on an isolated Host through websocket and CLI", async () => {
  const daemon = await createTestPaseoDaemon({ pluginsEnabled: false, mcpEnabled: false });
  expect(daemon.port).not.toBe(6767);
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    expect(client.getLastServerInfoMessage()?.features?.customScriptTools).toBe(true);
    const tool = {
      id: "order_query",
      description: "真实订单测试",
      type: "python" as const,
      code: [
        "import json,sys,os",
        "x=json.load(sys.stdin)",
        "open('script-proof.json','w').write(json.dumps(x))",
        "print(json.dumps({'order':x['order-id'],'host':os.getcwd()}))",
      ].join("\n"),
      inputSchema: {
        type: "object",
        properties: { "order-id": { type: "string" } },
        required: ["order-id"],
        additionalProperties: false,
      },
      outputSchema: {
        type: "object",
        properties: { order: { type: "string" }, host: { type: "string" } },
        required: ["order", "host"],
      },
    };
    const saved = await client.saveCliTool(tool, null);
    expect(saved.error).toBeNull();
    expect((await client.inspectCliTool(tool.id)).version).toBe(saved.version);
    const physical = JSON.parse(await readFile(join(daemon.paseoHome, "tools.json"), "utf8"));
    expect(physical.tools).toMatchObject([tool]);
    const run = await client.runCliTool(tool.id, { "order-id": "ws-123" });
    expect(run).toMatchObject({ exitCode: 0, error: null, output: { order: "ws-123" } });
    expect(JSON.parse(await readFile(join(daemon.paseoHome, "script-proof.json"), "utf8"))).toEqual(
      { "order-id": "ws-123" },
    );
    const cliPath = fileURLToPath(new URL("../../../../cli/src/index.ts", import.meta.url));
    const result = await new Promise<{ stdout: string; stderr: string; code: number | null }>(
      (resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            "--import",
            "tsx",
            cliPath,
            "tool",
            "--host",
            `127.0.0.1:${daemon.port}`,
            tool.id,
            "--order-id",
            "cli 456",
          ],
          { env: { ...process.env, PASEO_HOME: daemon.paseoHome, PASEO_PASSWORD: "" } },
        );
        let stdout = "",
          stderr = "";
        child.stdout.on("data", (chunk) => {
          stdout += chunk;
        });
        child.stderr.on("data", (chunk) => {
          stderr += chunk;
        });
        child.on("error", reject);
        child.on("close", (code) => resolve({ stdout, stderr, code }));
      },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ order: "cli 456" });
    expect(JSON.parse(await readFile(join(daemon.paseoHome, "script-proof.json"), "utf8"))).toEqual(
      { "order-id": "cli 456" },
    );
    expect((await client.saveCliTool({ ...tool, description: "改名" }, null)).error).toBeTruthy();
    expect((await client.runCliTool(tool.id, {})).exitCode).toBe(2);
    expect((await client.deleteCliTool(tool.id, saved.version!)).error).toBeNull();
    expect((await client.inspectCliTool(tool.id)).tool).toBeNull();
    expect(JSON.parse(await readFile(join(daemon.paseoHome, "tools.json"), "utf8")).tools).toEqual(
      [],
    );
  } finally {
    await client.close();
    await daemon.close();
  }
}, 60_000);

test("requires daemon management permission to save, delete and execute scripts", () => {
  const reader = new SessionAuthorization(["daemon.read"]);
  expect(reader.allowsInbound({ type: "cli_tools.inspect.request" })).toBe(true);
  for (const type of [
    "cli_tools.save.request",
    "cli_tools.delete.request",
    "cli_tools.run.request",
  ] as const)
    expect(reader.allowsInbound({ type })).toBe(false);
  const owner = new SessionAuthorization(["daemon.manage"]);
  expect(owner.allowsInbound({ type: "cli_tools.run.request" })).toBe(true);
});
