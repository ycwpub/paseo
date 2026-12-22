import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, expect, it } from "vitest";
import { McpStore } from "./mcp-store.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

it("awaits persisted MCP servers and serializes concurrent mutations across restart", async () => {
  const paseoHome = await mkdtemp(path.join(os.tmpdir(), "mcp-async-"));
  directories.push(paseoHome);
  const store = new McpStore({ paseoHome, logger: pino({ level: "silent" }) });
  const first = store.create({ name: "first", transport: { type: "stdio", command: "first" } });
  expect(first).toBeInstanceOf(Promise);
  await Promise.all([
    first,
    store.create({ name: "second", transport: { type: "stdio", command: "second" } }),
  ]);
  const restored = new McpStore({ paseoHome, logger: pino({ level: "silent" }) });
  expect((await restored.list()).map((server) => server.name)).toEqual(["first", "second"]);
  const [server] = await restored.list();
  await Promise.all([
    restored.update({ id: server!.id, name: "renamed" }),
    restored.updateTestResult(server!.id, { lastTestStatus: "connected", tools: [] }),
  ]);
  expect(
    await new McpStore({ paseoHome, logger: pino({ level: "silent" }) }).get(server!.id),
  ).toMatchObject({ name: "renamed", lastTestStatus: "connected" });
});

it("reloads external mcp.json edits into memory", async () => {
  const paseoHome = await mkdtemp(path.join(os.tmpdir(), "mcp-reload-"));
  directories.push(paseoHome);
  const store = new McpStore({ paseoHome, logger: pino({ level: "silent" }) });
  const server = await store.create({
    name: "first",
    transport: { type: "stdio", command: "first" },
  });
  const filePath = path.join(paseoHome, "mcp.json");
  const persisted = JSON.parse(await readFile(filePath, "utf8")) as {
    servers: Array<Record<string, unknown>>;
  };
  persisted.servers[0]!.description = "agent edited description";
  await writeFile(filePath, JSON.stringify(persisted, null, 2));

  const reloaded = await store.reload();
  expect(reloaded.changed).toBe(true);
  expect(reloaded.servers[0]).toMatchObject({
    id: server.id,
    description: "agent edited description",
  });
  expect((await store.list())[0]).toMatchObject({ description: "agent edited description" });
});
