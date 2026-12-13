import path from "node:path";
import { expect, test } from "vitest";
import { compilePlugin } from "../compiler.js";
import { readPluginManifest } from "../manifest.js";
import { builtinPlugins, resolveBuiltinPluginsRoot } from "./index.js";

test("workbench is a bundled native plugin with server and client contributions", async () => {
  expect(builtinPlugins).toContain("agent-dock-workbench");
  const directory = path.join(resolveBuiltinPluginsRoot(), "agent-dock-workbench");
  const manifest = await readPluginManifest(directory);
  expect(manifest.id).toBe("agent-dock-workbench");
  expect(manifest.name).toBe("Paseo 协作工作台");
  const compiled = await compilePlugin({
    server: path.join(directory, "index.server.ts"),
    client: path.join(directory, "index.client.tsx"),
  });
  expect(compiled.serverBundle).toContain("runtime.options.defer");
  expect(compiled.serverBundle).toContain("creative.trace.export");
  const clientText = compiled.clientBundle?.replace(/\\u([\da-f]{4})/gi, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
  expect(clientText).toContain("Paseo 协作工作台");
  expect(clientText).toContain("主会话");
});
