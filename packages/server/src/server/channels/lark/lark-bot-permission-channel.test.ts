import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { LarkChannelStore } from "./lark-channel-store.js";
import { LarkChannelService } from "./lark-channel-service.js";
import { buildLarkBotApplicationRequirements } from "./lark-bot-capability-requirements.js";
import { verifyLarkBotApplicationPermissions } from "./lark-bot-permission-verifier.js";
import type { LarkBotPermissionBinding } from "./lark-bot-permission-binding.js";

vi.mock("./lark-bot-permission-verifier.js", () => ({
  verifyLarkBotApplicationPermissions: vi.fn().mockResolvedValue(undefined),
}));

let home: string;
let store: LarkChannelStore;
let firstId: string;
const logger = pino({ enabled: false });
const requirements = buildLarkBotApplicationRequirements();

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(verifyLarkBotApplicationPermissions).mockResolvedValue({
    tenantScopes: [],
    userScopes: [],
  });
  home = await mkdtemp(path.join(tmpdir(), "paseo-permission-binding-"));
  store = new LarkChannelStore({ paseoHome: home, logger });
  await store.initialize();
  const first = await store.configure({
    createNew: true,
    appId: "cli_first",
    appSecret: "first_secret",
    domain: "feishu",
  });
  firstId = first.id;
  await store.configure({
    createNew: true,
    appId: "cli_second",
    appSecret: "second_secret",
    domain: "lark",
  });
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

// Exercise the public entry on a real persisted store without starting listeners
// or the rest of the channel runtime.
function verify(appId: string, botId?: string) {
  return Reflect.apply(
    LarkChannelService.prototype.verifyBotApplicationPermissions,
    {
      store,
      logger,
      assertBotApplicationPermissionBinding:
        LarkChannelService.prototype.assertBotApplicationPermissionBinding,
    },
    [appId, botId, requirements],
  ) as Promise<LarkBotPermissionBinding>;
}

test("uses the selected bot credentials and leaves physical configuration unchanged", async () => {
  const file = path.join(home, "channels", "lark.json");
  const before = await readFile(file);
  await verify("cli_first", firstId);
  expect(verifyLarkBotApplicationPermissions).toHaveBeenCalledWith(
    { appId: "cli_first", appSecret: "first_secret", domain: "feishu" },
    requirements,
    logger,
  );
  expect(await readFile(file)).toEqual(before);
});

test("resolves by app identity instead of the active bot when no bot ID is provided", async () => {
  await verify("cli_first");
  expect(verifyLarkBotApplicationPermissions).toHaveBeenCalledWith(
    expect.objectContaining({ appId: "cli_first", appSecret: "first_secret" }),
    requirements,
    logger,
  );
});

test("rejects bot/app mismatch before querying any permissions", async () => {
  await expect(verify("cli_second", firstId)).rejects.toThrow("不匹配");
  expect(verifyLarkBotApplicationPermissions).not.toHaveBeenCalled();
});

test("rejects unknown bot and app identities without using active credentials", async () => {
  await expect(verify("cli_second", "missing-bot")).rejects.toThrow("不匹配");
  await expect(verify("cli_missing")).rejects.toThrow("不匹配");
  expect(verifyLarkBotApplicationPermissions).not.toHaveBeenCalled();
});

test.each([{ appId: "cli_changed" }, { appSecret: "changed_secret" }, { domain: "lark" as const }])(
  "rejects credentials changed during permission query: %j",
  async (change) => {
    vi.mocked(verifyLarkBotApplicationPermissions).mockImplementationOnce(async () => {
      await store.configure({ botId: firstId, ...change });
      return { tenantScopes: [], userScopes: [] };
    });
    await expect(verify("cli_first", firstId)).rejects.toThrow("凭证");
  },
);

test("atomically rejects changed credentials before configuration writes", async () => {
  const binding = await verify("cli_first", firstId);
  await store.configure({ botId: firstId, appId: "cli_changed" });
  const before = await readFile(store.getFilePath());
  await expect(
    store.configure({ botId: firstId, name: "must not be saved" }, binding.credentialFingerprint),
  ).rejects.toThrow("凭证");
  expect(await readFile(store.getFilePath())).toEqual(before);
});

test("detects credentials changed and then restored during the query", async () => {
  vi.mocked(verifyLarkBotApplicationPermissions).mockImplementationOnce(async () => {
    await store.configure({ botId: firstId, appSecret: "changed_secret" });
    await store.configure({ botId: firstId, appSecret: "first_secret" });
    return { tenantScopes: [], userScopes: [] };
  });
  await expect(verify("cli_first", firstId)).rejects.toThrow("凭证");
});

test("allows a verified configuration update without changing credentials", async () => {
  const binding = await verify("cli_first", firstId);
  const bot = await store.configure(
    { botId: firstId, name: "verified bot" },
    binding.credentialFingerprint,
  );
  expect(bot.name).toBe("verified bot");
  expect(bot.config.appId).toBe("cli_first");
});
