import { mkdtemp, rm } from "node:fs/promises";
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
