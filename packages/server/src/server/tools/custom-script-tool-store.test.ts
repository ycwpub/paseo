import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inspectScriptTool, saveScriptTool, deleteScriptTool } from "./custom-script-tool-store.js";

let home: string;
const tool = {
  id: "hello_world",
  type: "bash" as const,
  description: "hello",
  code: "printf '{\"hello\":true}'",
  inputSchema: { type: "object", properties: {} },
  outputSchema: { type: "object" },
};
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "paseo-script-store-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe("Host custom script tools", () => {
  it("preserves registered usage and requirements when the page edits visible fields", async () => {
    const original = { ...tool, usage: "paseo tool hello_world --custom", requirements: ["jq"] };
    await saveScriptTool(home, original, null);
    const inspected = await inspectScriptTool(home, tool.id);
    const saved = await saveScriptTool(
      home,
      { ...tool, description: "updated" },
      inspected.version,
    );
    expect(saved.tool).toMatchObject({
      usage: original.usage,
      requirements: original.requirements,
    });
    expect((await inspectScriptTool(home, tool.id)).tool).toEqual(saved.tool);
  });
  it("creates, reads, updates and deletes while retaining argv tools", async () => {
    const legacy = { id: "legacy", command: ["node", "-v"] };
    await writeFile(join(home, "tools.json"), JSON.stringify({ tools: [legacy] }));
    const saved = await saveScriptTool(home, tool, null);
    expect(saved.error).toBeNull();
    expect(saved.tool?.id).toBe(tool.id);
    expect(saved.version).toEqual(expect.any(String));
    expect(await inspectScriptTool(home, tool.id)).toEqual(saved);
    const updated = await saveScriptTool(home, { ...tool, description: "updated" }, saved.version);
    expect(updated.error).toBeNull();
    expect(updated.version).not.toBe(saved.version);
    expect((await deleteScriptTool(home, tool.id, updated.version!)).error).toBeNull();
    expect((await inspectScriptTool(home, tool.id)).tool).toBeNull();
    expect(JSON.parse(await readFile(join(home, "tools.json"), "utf8")).tools).toEqual([legacy]);
  });

  it("rejects a stale edit without discarding the newer code", async () => {
    const created = await saveScriptTool(home, tool, null);
    const newer = await saveScriptTool(home, { ...tool, code: "printf '{}'" }, created.version);
    const stale = await saveScriptTool(home, { ...tool, code: "printf 'null'" }, created.version);
    expect(stale.error).toMatch(/冲突|changed|conflict/i);
    expect((await inspectScriptTool(home, tool.id)).version).toBe(newer.version);
  });

  it("does not overwrite invalid config, builtins or duplicate creations", async () => {
    expect((await saveScriptTool(home, { ...tool, id: "pull-master" }, null)).error).toBeTruthy();
    await saveScriptTool(home, tool, null);
    expect((await saveScriptTool(home, tool, null)).error).toBeTruthy();
    await writeFile(join(home, "tools.json"), "{broken");
    expect((await saveScriptTool(home, tool, null)).error).toBeTruthy();
    expect(await readFile(join(home, "tools.json"), "utf8")).toBe("{broken");
  });
});
