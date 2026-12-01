import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dispatchCliToolCatalogMessage, readCliToolCatalog } from "./cli-tool-catalog-store.js";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "paseo-tools-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe("Host CLI tool registration", () => {
  it("returns the Host directory via RPC without exposing the executable argv", async () => {
    await writeFile(
      join(home, "tools.json"),
      JSON.stringify({
        tools: [{ id: "hello", command: ["node", "/tmp/private-script.js"] }],
      }),
    );
    const responses: SessionOutboundMessage[] = [];
    await dispatchCliToolCatalogMessage(
      { type: "cli_tools.list.request", requestId: "catalog-request" },
      home,
      (message) => responses.push(message),
    );
    expect(responses).toEqual([
      {
        type: "cli_tools.list.response",
        payload: {
          requestId: "catalog-request",
          configPath: join(home, "tools.json"),
          configError: null,
          error: null,
          tools: expect.arrayContaining([
            expect.objectContaining({
              id: "hello",
              command: "paseo tool hello",
            }),
          ]),
        },
      },
    ]);
    expect(JSON.stringify(responses)).not.toContain("private-script.js");
  });
  it("returns builtin tools without requiring a config file", async () => {
    expect(await readCliToolCatalog(home)).toMatchObject({
      configPath: join(home, "tools.json"),
      configError: null,
      tools: [
        expect.objectContaining({ id: "pull-master", source: "builtin" }),
        expect.objectContaining({ id: "usage", source: "builtin" }),
      ],
    });
  });
  it("reads changes on the next request and preserves execution argv", async () => {
    const config = { tools: [{ id: "hello", command: ["node", "a script.js", "--flag"] }] };
    await writeFile(join(home, "tools.json"), JSON.stringify(config));
    expect((await readCliToolCatalog(home)).customTools[0].command).toEqual(
      config.tools[0].command,
    );
    await writeFile(join(home, "tools.json"), '{"tools":[]}');
    expect((await readCliToolCatalog(home)).customTools).toEqual([]);
  });
  it.each(["{", '{"tools":[{"id":"pull-master","command":["node"]}]}'])(
    "retains builtin tools with malformed registration %s",
    async (text) => {
      await writeFile(join(home, "tools.json"), text);
      const catalog = await readCliToolCatalog(home);
      expect(catalog.tools[0].id).toBe("pull-master");
      expect(catalog.configError).toEqual(expect.any(String));
      expect(catalog.customTools).toEqual([]);
    },
  );
});
