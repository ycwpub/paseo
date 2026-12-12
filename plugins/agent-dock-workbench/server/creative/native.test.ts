import path from "node:path";
import { readFile, stat } from "node:fs/promises";
import pino from "pino";
import { expect, it } from "vitest";
import { createPaseoApi } from "@getpaseo/client";
import { resolveDaemonVersion } from "../../../../packages/server/src/server/daemon-version.js";
import { createTestAgentClient } from "../../../../packages/server/src/server/test-utils/fake-agent-client.js";
import { DaemonClient } from "../../../../packages/server/src/server/test-utils/daemon-client.js";
import { createTestPaseoDaemon } from "../../../../packages/server/src/server/test-utils/paseo-daemon.js";
import { BuiltinPluginLoader } from "../../../../packages/server/src/server/plugins/builtin/index.js";
import * as rpc from "../../shared/creative.js";
import { ThemeStore } from "./themes.js";

it("loads the full builtin and exports real redacted timeline, PNG, and durable themes", async () => {
  const appVersion = resolveDaemonVersion(
    new URL("../../../../packages/server/src/server/daemon-version.ts", import.meta.url).href,
  );
  const daemon = await createTestPaseoDaemon({
    agentClients: { claude: createTestAgentClient("claude") },
    builtinPlugins: new BuiltinPluginLoader(undefined, ["agent-dock-workbench"]),
    pluginsEnabled: true,
    logger: pino({ level: "error" }),
    mcpEnabled: false,
    relayEnabled: false,
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion });
  try {
    await client.connect();
    await client.fetchAgents({ subscribe: {} });
    expect(await client.getPluginCatalog()).toEqual([
      expect.objectContaining({ id: "agent-dock-workbench" }),
    ]);
    const paseo = createPaseoApi(client);
    const agent = await paseo.agents.create({
      config: { provider: "claude/test-model" },
      cwd: daemon.paseoHome,
      title: "Isolated creative E2E",
    });
    const secret = "sk-nativefixture123456789";
    await agent.send(
      `Native creative marker; api_key=${secret}\n\n\`\`\`mermaid\ngraph TD\n  A[Native] --> B[Export]\n\`\`\``,
    );
    expect((await agent.waitForFinish(15000)).status).toBe("idle");
    const native = await agent.timeline.refetch({
      direction: "tail",
      limit: 100,
      projection: "canonical",
    });
    expect(native.error).toBeFalsy();
    const sessions = rpc.traceSessionsRpc.output.parse(
      await client.invokePluginRpc("agent-dock-workbench", rpc.traceSessionsRpc.name, {}),
    );
    expect(sessions.sessions).toContainEqual({ agentId: agent.id, title: "Isolated creative E2E" });
    const turns = rpc.traceTurnsRpc.output.parse(
      await client.invokePluginRpc("agent-dock-workbench", rpc.traceTurnsRpc.name, {
        agentId: agent.id,
      }),
    );
    expect(turns.turns).toHaveLength(1);
    const turnExport = rpc.traceExportRpc.output.parse(
      await client.invokePluginRpc("agent-dock-workbench", rpc.traceExportRpc.name, {
        agentId: agent.id,
        scope: "turn",
        turnId: turns.turns[0]!.turnId,
        lang: "en",
        format: "md",
      }),
    );
    expect(turnExport.content).toContain("# Session Trace");
    expect(turnExport.content).not.toContain(secret);
    const exported = rpc.traceExportRpc.output.parse(
      await client.invokePluginRpc("agent-dock-workbench", rpc.traceExportRpc.name, {
        agentId: agent.id,
        format: "json",
        pageSize: 1,
      }),
    );
    expect(exported.snapshotMaxSequence).toBe(native.window.maxSeq);
    expect(exported.content).toContain("Native creative marker");
    expect(exported.content).not.toContain(secret);
    expect(exported.redactionCount).toBeGreaterThan(0);
    expect(await readFile(exported.path!, "utf8")).toBe(exported.content);
    expect((await stat(exported.path!)).mode & 0o777).toBe(0o600);
    const rendered = rpc.traceImageRenderRpc.output.parse(
      await client.invokePluginRpc("agent-dock-workbench", rpc.traceImageRenderRpc.name, {
        agentId: agent.id,
        options: {},
        style: { width: 640 },
      }),
    );
    const bytes = await readFile(rendered.path);
    expect(bytes.subarray(1, 4).toString()).toBe("PNG");
    expect(bytes.toString("base64")).toBe(rendered.pngBase64);
    expect((await stat(rendered.path)).mode & 0o777).toBe(0o600);
    const theme = rpc.themeSaveRpc.output.parse(
      await client.invokePluginRpc("agent-dock-workbench", rpc.themeSaveRpc.name, {
        name: "Native persisted",
        appearance: "dark",
        colors: { background: "#abc" },
      }),
    );
    expect(theme.colors.background).toBe("#aabbcc");
    const themes = rpc.themesStateRpc.output.parse(
      await client.invokePluginRpc("agent-dock-workbench", rpc.themesStateRpc.name, {}),
    );
    expect(themes.themes).toEqual([theme]);
    const root = path.join(daemon.paseoHome, "plugin-settings", "agent-dock-workbench", "data");
    expect(await readFile(path.join(root, "creative-themes.json"), "utf8")).toContain(theme.id);
    expect((await new ThemeStore(path.join(root, "creative-themes.json")).state()).themes).toEqual([
      theme,
    ]);
  } finally {
    await client.close();
    await daemon.close();
  }
}, 60000);
