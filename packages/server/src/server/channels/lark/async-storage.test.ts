import { afterEach, expect, test } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { LarkChannelStore } from "./lark-channel-store.js";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.map((home) => rm(home, { recursive: true, force: true })));
});

test("awaited channel open loads durable data and concurrent mutations survive restart", async () => {
  const paseoHome = await mkdtemp(path.join(tmpdir(), "paseo-async-channel-"));
  homes.push(paseoHome);
  const options = { paseoHome, logger: pino({ level: "silent" }) };
  const store = await LarkChannelStore.open(options);
  await Promise.all(
    Array.from(
      { length: 12 },
      async (_, index) =>
        await store.configure({ createNew: true, appId: `app-${index}`, appSecret: "secret" }),
    ),
  );
  const restarted = await LarkChannelStore.open(options);
  expect(
    restarted
      .getBots()
      .map((bot) => bot.config.appId)
      .sort(),
  ).toEqual(Array.from({ length: 12 }, (_, index) => `app-${index}`).sort());
});

test("channel open rejects unreadable persisted data rather than serving empty state", async () => {
  const paseoHome = await mkdtemp(path.join(tmpdir(), "paseo-async-channel-invalid-"));
  homes.push(paseoHome);
  const options = { paseoHome, logger: pino({ level: "silent" }) };
  const store = await LarkChannelStore.open(options);
  await mkdir(path.dirname(store.getFilePath()), { recursive: true });
  await writeFile(store.getFilePath(), "{invalid", "utf8");
  await expect(LarkChannelStore.open(options)).rejects.toThrow();
});
