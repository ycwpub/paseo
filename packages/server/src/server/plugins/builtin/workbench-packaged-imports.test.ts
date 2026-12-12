import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { compilePlugin } from "../compiler.js";
import { resolveBuiltinPluginsRoot } from "./index.js";
import { stageBuiltinPluginDependencies } from "./dependencies.js";

test("workbench compiles outside the repository without internal package resolution", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-packaged-workbench-"));
  try {
    await cp(path.join(resolveBuiltinPluginsRoot(), "agent-dock-workbench"), directory, {
      recursive: true,
    });
    await stageBuiltinPluginDependencies(
      path.join(resolveBuiltinPluginsRoot(), "agent-dock-workbench"),
      directory,
    );
    const compiled = await compilePlugin({
      server: path.join(directory, "index.server.ts"),
      client: path.join(directory, "index.client.tsx"),
    });
    expect(compiled.serverBundle).toContain("channels.configure");
    expect(compiled.clientBundle).toContain("channels.configure");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
