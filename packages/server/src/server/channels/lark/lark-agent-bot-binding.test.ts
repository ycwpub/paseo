import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { platform, tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { AgentManager } from "../../agent/agent-manager.js";
import { AgentStorage } from "../../agent/agent-storage.js";
import { attachAgentStoragePersistence } from "../../persistence-hooks.js";
import { createTestAgentClient } from "../../test-utils/fake-agent-client.js";
import type { PluginSessionsRuntime, SessionOpenWireRequest } from "../../plugins/agent-tools.js";
import type { StoredLarkChannelBot } from "./lark-channel-store.js";
import {
  createLarkAgentBotLabels,
  hasLarkAgentBotBinding,
  withLarkAgentBotSessions,
} from "./lark-agent-bot-binding.js";

vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  platform: vi.fn(() => process.platform),
}));

function bot(id = "bot-a", appId = "cli_a", appSecret = "secret-a") {
  return {
    id,
    config: { enabled: true, appId, appSecret, domain: "feishu" },
  } as StoredLarkChannelBot;
}

function request(labels: Record<string, string>): SessionOpenWireRequest {
  return {
    agentId: "agent-a",
    provider: "codex",
    cwd: "/repo",
    workspaceId: null,
    reason: "create",
    purpose: "interactive",
    title: null,
    background: true,
    labels,
    metadata: {},
    env: {
      FEISHU_APP_ID: "default-app",
      LARKSUITE_CLI_USER_ACCESS_TOKEN: "unrelated-user",
      LARKSUITE_CLI_TENANT_ACCESS_TOKEN: "unrelated-bot",
    },
    tools: [],
    mcpServers: {},
  };
}

function runtime() {
  const openSession = vi.fn(async (input: SessionOpenWireRequest) => ({
    ...input,
    env: { ...input.env, FEISHU_APP_SECRET: "plugin-default" },
    tools: [],
    mcpServerOwners: {},
  }));
  return {
    openSession,
    sessionLaunched: vi.fn(),
    sessionLaunchFailed: vi.fn(),
    refreshSession: vi.fn(async () => ({ stale: false })),
    sessionTools: vi.fn(() => []),
    closeSession: vi.fn(),
    callTool: vi.fn(),
  } satisfies PluginSessionsRuntime;
}

async function credentialProfile(env: Record<string, string> | undefined) {
  if (!env?.LARKSUITE_CLI_CONFIG_DIR) throw new Error("Missing isolated CLI directory");
  const dir = env.LARKSUITE_CLI_CONFIG_DIR;
  const config = JSON.parse(await readFile(path.join(dir, "config.json"), "utf8"));
  return {
    dir,
    config,
    secret: await readFile(config.apps[0].appSecret.id, "utf8"),
  };
}

describe.each(["darwin", "linux"] as const)("Lark Agent bot binding on %s", (testPlatform) => {
  let userHome: string;
  let credentialDir: string;
  beforeEach(async () => {
    vi.mocked(platform).mockReturnValue(testPlatform);
    userHome = await mkdtemp(path.join(tmpdir(), "paseo-lark-user-home-"));
    credentialDir =
      testPlatform === "linux"
        ? path.join(userHome, ".local", "share", "lark-cli")
        : path.join(userHome, "Library", "Application Support", "lark-cli");
    vi.stubEnv("HOME", userHome);
    vi.stubEnv("LARKSUITE_CLI_DATA_DIR", "");
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(userHome, { recursive: true, force: true });
  });

  test("registers Linux native users from ~/.local/share/lark-cli instead of the macOS directory", async () => {
    vi.mocked(platform).mockReturnValue("linux");
    const linuxDir = path.join(userHome, ".local", "share", "lark-cli");
    await mkdir(linuxDir, { recursive: true });
    await writeFile(path.join(linuxDir, "cli_a_ou_linux.enc"), "opaque-linux");
    const macDir = path.join(userHome, "Library", "Application Support", "lark-cli");
    await mkdir(macDir, { recursive: true });
    await writeFile(path.join(macDir, "cli_a_ou_mac.enc"), "opaque-mac");
    const sessions = withLarkAgentBotSessions(runtime(), () => bot());
    try {
      const opened = await sessions.openSession(request(createLarkAgentBotLabels(bot())));
      expect((await credentialProfile(opened.env)).config.apps[0].users).toEqual([
        { userOpenId: "ou_linux" },
      ]);
    } finally {
      sessions.closeSession("agent-a");
    }
  });

  test("includes the task application's native authorized user in its on-disk CLI profile", async () => {
    await mkdir(credentialDir, { recursive: true });
    await writeFile(path.join(credentialDir, "cli_a_ou_alice.enc"), "opaque-encrypted-token");
    const sessions = withLarkAgentBotSessions(runtime(), () => bot());
    try {
      const opened = await sessions.openSession(request(createLarkAgentBotLabels(bot())));
      const profile = await credentialProfile(opened.env);
      expect(profile.config.apps[0].users).toEqual([{ userOpenId: "ou_alice" }]);
      expect(profile.config.currentApp).toBe("cli_a");
      expect(JSON.stringify(profile.config)).not.toContain("opaque-encrypted-token");
    } finally {
      sessions.closeSession("agent-a");
    }
  });

  test("matches the entire app ID and ignores secret files, invalid names, directories and symlinks", async () => {
    await mkdir(credentialDir, { recursive: true });
    for (const filename of [
      "cli_a_ou_bob.enc",
      "cli_a_ou_alice.enc",
      "cli_b_ou_other.enc",
      "cli_a_extra_ou_prefix.enc",
      "CLI_a_ou_case.enc",
      "appsecret_cli_a.enc",
      "cli_a_.enc",
      "cli_a_ou_.enc",
      "cli_a_ou_alice.enc.backup",
      "cli_a_user.enc",
      "cli_a_ou_bad-name.enc",
    ]) {
      await writeFile(path.join(credentialDir, filename), "opaque");
    }
    await mkdir(path.join(credentialDir, "cli_a_ou_directory.enc"));
    await symlink(
      path.join(credentialDir, "cli_b_ou_other.enc"),
      path.join(credentialDir, "cli_a_ou_symlink.enc"),
    );
    const sessions = withLarkAgentBotSessions(runtime(), () => bot());
    try {
      const opened = await sessions.openSession(request(createLarkAgentBotLabels(bot())));
      expect((await credentialProfile(opened.env)).config.apps[0].users).toEqual([
        { userOpenId: "ou_alice" },
        { userOpenId: "ou_bob" },
      ]);
    } finally {
      sessions.closeSession("agent-a");
    }
  });

  test("keeps users empty when only another application's authorization exists", async () => {
    await mkdir(credentialDir, { recursive: true });
    await writeFile(path.join(credentialDir, "cli_b_ou_other.enc"), "opaque");
    const sessions = withLarkAgentBotSessions(runtime(), () => bot());
    try {
      const opened = await sessions.openSession(request(createLarkAgentBotLabels(bot())));
      expect((await credentialProfile(opened.env)).config.apps[0].users).toEqual([]);
    } finally {
      sessions.closeSession("agent-a");
    }
  });

  test("rescans native users when a launched session resumes after authorization changes", async () => {
    await mkdir(credentialDir, { recursive: true });
    const oldCredential = path.join(credentialDir, "cli_a_ou_old.enc");
    await writeFile(oldCredential, "opaque-old");
    const sessions = withLarkAgentBotSessions(runtime(), () => bot());
    const input = request(createLarkAgentBotLabels(bot()));
    try {
      const opened = await sessions.openSession(input);
      expect((await credentialProfile(opened.env)).config.apps[0].users).toEqual([
        { userOpenId: "ou_old" },
      ]);
      sessions.sessionLaunched(input.agentId);
      await rm(oldCredential);
      await writeFile(path.join(credentialDir, "cli_a_ou_new.enc"), "opaque-new");
      const resumed = await sessions.openSession({ ...input, reason: "resume" });
      expect((await credentialProfile(resumed.env)).config.apps[0].users).toEqual([
        { userOpenId: "ou_new" },
      ]);
      sessions.sessionLaunched(input.agentId);
      await rm(credentialDir, { recursive: true });
      const withoutAuthorization = await sessions.openSession({ ...input, reason: "resume" });
      expect((await credentialProfile(withoutAuthorization.env)).config.apps[0].users).toEqual([]);
    } finally {
      sessions.closeSession(input.agentId);
    }
  });

  test("preserves filesystem errors instead of treating a failed scan as missing authorization", async () => {
    await mkdir(path.dirname(credentialDir), { recursive: true });
    await writeFile(credentialDir, "not-a-directory");
    const sessions = withLarkAgentBotSessions(runtime(), () => bot());
    const input = request(createLarkAgentBotLabels(bot()));
    try {
      await expect(sessions.openSession(input)).rejects.toMatchObject({ code: "ENOTDIR" });
    } finally {
      sessions.closeSession(input.agentId);
    }
  });

  test("AgentManager passes credentials on create and persisted resume without saving them", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "paseo-bot-agent-"));
    const logger = pino({ level: "silent" });
    const storage = new AgentStorage(path.join(home, "agents"), logger);
    const client = createTestAgentClient("codex", { supportsMcpServers: true });
    const create = vi.spyOn(client, "createSession");
    const resume = vi.spyOn(client, "resumeSession");
    let currentBot = bot();
    const makeManager = () =>
      new AgentManager({
        clients: { codex: client },
        registry: storage,
        logger,
        pluginSessions: withLarkAgentBotSessions(runtime(), () => currentBot),
      });
    const manager = makeManager();
    const detach = attachAgentStoragePersistence(logger, manager, storage);
    let resumedManager: AgentManager | undefined;
    let detachResumed: (() => void) | undefined;
    try {
      const agent = await manager.createAgent({ provider: "codex", cwd: home }, undefined, {
        labels: createLarkAgentBotLabels(currentBot),
      });
      const created = await credentialProfile(create.mock.calls[0]?.[1]?.env);
      expect(created.config.apps[0].appId).toBe("cli_a");
      expect(created.secret).toBe("secret-a");
      await manager.flush();
      await storage.flush();
      const record = await storage.get(agent.id);
      expect(record?.labels).toEqual(createLarkAgentBotLabels(currentBot));
      expect(record?.launchEnv).toBeUndefined();
      if (!record?.persistence) throw new Error("Provider persistence was not saved");
      await manager.closeAgent(agent.id);
      currentBot = bot("bot-a", "cli_a", "rotated-secret");
      resumedManager = makeManager();
      detachResumed = attachAgentStoragePersistence(logger, resumedManager, storage);
      await resumedManager.resumeAgentFromPersistence(record.persistence, undefined, agent.id);
      const resumed = await credentialProfile(resume.mock.calls[0]?.[2]?.env);
      expect(resumed.config.apps[0].appId).toBe("cli_a");
      expect(resumed.secret).toBe("rotated-secret");
      await resumedManager.flush();
      await storage.flush();
      const files = await readdir(path.join(home, "agents"), { recursive: true });
      const persisted = (
        await Promise.all(
          files
            .filter((name) => name.endsWith(".json"))
            .map((name) => readFile(path.join(home, "agents", name), "utf8")),
        )
      ).join("\n");
      expect(persisted).not.toContain("secret-a");
      expect(persisted).not.toContain("rotated-secret");
      expect(persisted).not.toContain("FEISHU_APP_SECRET");
    } finally {
      for (const active of [manager, resumedManager]) {
        if (active) {
          for (const agent of active.listAgents()) await active.closeAgent(agent.id);
          await active.flush();
        }
      }
      detach();
      detachResumed?.();
      await storage.flush();
      await rm(home, { recursive: true, force: true });
    }
  });

  test("overrides unrelated credentials after plugin hooks without exposing secrets to their records", async () => {
    const plugins = runtime();
    const input = request(createLarkAgentBotLabels(bot()));
    const sessions = withLarkAgentBotSessions(plugins, () => bot());
    const result = await sessions.openSession(input);
    try {
      const profile = await credentialProfile(result.env);
      expect(profile.config.apps).toEqual([
        {
          appId: "cli_a",
          appSecret: { source: "file", id: path.join(profile.dir, "app-secret") },
          brand: "feishu",
          defaultAs: "bot",
          strictMode: "off",
          users: [],
        },
      ]);
      expect(profile.secret).toBe("secret-a");
      for (const file of [
        profile.dir,
        path.join(profile.dir, "config.json"),
        path.join(profile.dir, "app-secret"),
      ]) {
        expect((await stat(file)).mode & 0o077).toBe(0);
      }
      expect(result.env).toMatchObject({
        LARKSUITE_CLI_APP_ID: "",
        LARKSUITE_CLI_APP_SECRET: "",
        LARKSUITE_CLI_PROFILE: "cli_a",
        LARKSUITE_CLI_USER_ACCESS_TOKEN: "",
        LARKSUITE_CLI_TENANT_ACCESS_TOKEN: "",
        LARKSUITE_CLI_TENANT_ACCESS_TOKEN_SOURCE: "",
        LARKSUITE_CLI_AUTH_PROXY: "",
        LARK_CLI_APP_ID: "",
        LARK_CLI_APP_SECRET: "",
        FEISHU_APP_ID: "",
        FEISHU_APP_SECRET: "",
        FEISHU_BOT_APP_ID: "",
        FEISHU_BOT_APP_SECRET: "",
        LARKSUITE_CLI_DEFAULT_AS: "bot",
        LARKSUITE_CLI_STRICT_MODE: "off",
      });
      expect(result.appendSystemPrompt?.join("\n")).toContain("bytedcli lark");
      expect(result.appendSystemPrompt?.join("\n")).toContain("同一应用");
      expect(result.appendSystemPrompt?.join("\n")).toContain("用户身份");
      expect(result.appendSystemPrompt?.join("\n")).toContain("CLI 或 Skill");
      expect(result.appendSystemPrompt?.join("\n")).toContain("禁止使用其他机器人");
      expect(result.appendSystemPrompt?.join("\n")).not.toContain("禁止切换 user");
      expect(JSON.stringify(result)).not.toContain("secret-a");
      expect(JSON.stringify(input)).not.toContain("secret-a");
      const pluginResult = await plugins.openSession.mock.results[0]!.value;
      expect(JSON.stringify(pluginResult)).not.toContain("secret-a");
      expect(JSON.stringify(pluginResult)).not.toContain(profile.dir);
    } finally {
      sessions.closeSession(input.agentId);
    }
  });

  test("resolves each robot independently on concurrent opens and refreshes credentials on resume", async () => {
    await mkdir(credentialDir, { recursive: true });
    await writeFile(path.join(credentialDir, "cli_a_ou_alice.enc"), "opaque-a");
    await writeFile(path.join(credentialDir, "cli_b_ou_bob.enc"), "opaque-b");
    let first = bot();
    const second = bot("bot-b", "cli_b", "secret-b");
    const sessions = withLarkAgentBotSessions(runtime(), (id) =>
      id === first.id ? first : second,
    );
    const input = request(createLarkAgentBotLabels(first));
    try {
      const [a, b] = await Promise.all([
        sessions.openSession(input),
        sessions.openSession({ ...request(createLarkAgentBotLabels(second)), agentId: "agent-b" }),
      ]);
      expect((await credentialProfile(a.env)).secret).toBe("secret-a");
      expect((await credentialProfile(b.env)).secret).toBe("secret-b");
      expect((await credentialProfile(a.env)).config.apps[0].users).toEqual([
        { userOpenId: "ou_alice" },
      ]);
      expect((await credentialProfile(b.env)).config.apps[0].users).toEqual([
        { userOpenId: "ou_bob" },
      ]);
      expect(a.env.LARKSUITE_CLI_CONFIG_DIR).not.toBe(b.env.LARKSUITE_CLI_CONFIG_DIR);
      sessions.sessionLaunched(input.agentId);
      sessions.sessionLaunched("agent-b");
      first = bot("bot-a", "cli_a", "rotated-secret");
      const resumed = await sessions.openSession({ ...input, reason: "resume" });
      expect((await credentialProfile(resumed.env)).secret).toBe("rotated-secret");
      sessions.sessionLaunchFailed(input.agentId);
      await vi.waitFor(async () => {
        await expect(stat(resumed.env.LARKSUITE_CLI_CONFIG_DIR!)).rejects.toMatchObject({
          code: "ENOENT",
        });
      });
      expect((await credentialProfile(a.env)).secret).toBe("secret-a");
      sessions.closeSession(input.agentId);
      await vi.waitFor(async () => {
        await expect(stat(a.env.LARKSUITE_CLI_CONFIG_DIR!)).rejects.toMatchObject({
          code: "ENOENT",
        });
      });
    } finally {
      sessions.closeSession(input.agentId);
      sessions.closeSession("agent-b");
    }
  });

  test.each(["deleted", "disabled", "app-changed", "missing-secret"] as const)(
    "refuses %s bot bindings without consulting a default robot",
    async (change) => {
      const current = bot();
      if (change === "disabled") current.config.enabled = false;
      if (change === "app-changed") current.config.appId = "cli_b";
      if (change === "missing-secret") current.config.appSecret = null;
      const plugins = runtime();
      const sessions = withLarkAgentBotSessions(plugins, () =>
        change === "deleted" ? null : current,
      );
      await expect(
        sessions.openSession(
          request({
            "lark.botId": "bot-a",
            "paseo.lark.botId": "bot-a",
            "paseo.lark.appId": "cli_a",
          }),
        ),
      ).rejects.toThrow(/机器人/);
      expect(plugins.openSession).not.toHaveBeenCalled();
    },
  );

  test("leaves unrelated agent sessions and plugin methods intact", async () => {
    const plugins = runtime();
    const getBot = vi.fn(() => bot());
    const sessions = withLarkAgentBotSessions(plugins, getBot);
    const result = await sessions.openSession(request({}));
    expect(result.env.FEISHU_APP_SECRET).toBe("plugin-default");
    expect(getBot).not.toHaveBeenCalled();
    sessions.sessionLaunched("agent-a");
    expect(plugins.sessionLaunched).toHaveBeenCalledWith("agent-a");
  });

  test("rejects unprotected or incomplete legacy bindings before opening a provider", async () => {
    const plugins = runtime();
    const sessions = withLarkAgentBotSessions(plugins, () => bot());
    for (const labels of [
      { "lark.botId": "bot-a", "lark.appId": "cli_a" },
      { "lark.botId": "bot-a" },
    ]) {
      await expect(sessions.openSession({ ...request(labels), reason: "resume" })).rejects.toThrow(
        /绑定/,
      );
    }
    expect(plugins.openSession).not.toHaveBeenCalled();
  });

  test("opens history without requiring live bot credentials", async () => {
    const plugins = runtime();
    const getBot = vi.fn(() => null);
    const sessions = withLarkAgentBotSessions(plugins, getBot);
    const result = await sessions.openSession({
      ...request(createLarkAgentBotLabels(bot())),
      purpose: "history",
    });
    expect(result.env.FEISHU_APP_SECRET).toBe("plugin-default");
    expect(getBot).not.toHaveBeenCalled();
  });

  test("only reuses agents with the exact robot and application binding", () => {
    const labels = createLarkAgentBotLabels(bot());
    expect(hasLarkAgentBotBinding(labels, bot())).toBe(true);
    expect(hasLarkAgentBotBinding({}, bot())).toBe(false);
    expect(hasLarkAgentBotBinding(labels, bot("bot-b", "cli_a"))).toBe(false);
    expect(hasLarkAgentBotBinding(labels, bot("bot-a", "cli_b"))).toBe(false);
  });
});

describe("Lark CLI Linux data directory", () => {
  let userHome: string;
  let defaultDir: string;
  let dataDir: string;
  beforeEach(async () => {
    vi.mocked(platform).mockReturnValue("linux");
    userHome = await mkdtemp(path.join(tmpdir(), "paseo-lark-linux-home-"));
    defaultDir = path.join(userHome, ".local", "share", "lark-cli");
    dataDir = path.join(userHome, "custom-data");
    vi.stubEnv("HOME", userHome);
    vi.stubEnv("LARKSUITE_CLI_DATA_DIR", "");
    await mkdir(defaultDir, { recursive: true });
    await writeFile(path.join(defaultDir, "cli_a_ou_default.enc"), "opaque-default");
    await mkdir(path.join(dataDir, "lark-cli"), { recursive: true });
    await writeFile(path.join(dataDir, "cli_a_ou_wronglevel.enc"), "opaque-root");
    await writeFile(path.join(dataDir, "lark-cli", "cli_a_ou_custom.enc"), "opaque-custom");
    await writeFile(path.join(dataDir, "lark-cli", "cli_b_ou_other.enc"), "opaque-other");
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(userHome, { recursive: true, force: true });
  });

  async function openProfile(env: Record<string, string> = {}) {
    const sessions = withLarkAgentBotSessions(runtime(), () => bot());
    try {
      const opened = await sessions.openSession({
        ...request(createLarkAgentBotLabels(bot())),
        env,
      });
      const profile = await credentialProfile(opened.env);
      return { users: profile.config.apps[0].users, env: opened.env };
    } finally {
      sessions.closeSession("agent-a");
    }
  }

  test("inherits host DATA_DIR and scans its lark-cli child with strict app matching", async () => {
    vi.stubEnv("LARKSUITE_CLI_DATA_DIR", dataDir);
    const opened = await openProfile();
    expect(opened.users).toEqual([{ userOpenId: "ou_custom" }]);
    expect(opened.env.LARKSUITE_CLI_DATA_DIR).toBe(dataDir);
  });

  test("uses DATA_DIR returned by plugin hooks instead of the inherited directory", async () => {
    vi.stubEnv("LARKSUITE_CLI_DATA_DIR", path.join(userHome, "wrong-host-data"));
    const plugins = runtime();
    plugins.openSession.mockImplementation(async (input) => ({
      ...input,
      env: { ...input.env, LARKSUITE_CLI_DATA_DIR: dataDir },
      tools: [],
      mcpServerOwners: {},
    }));
    const sessions = withLarkAgentBotSessions(plugins, () => bot());
    try {
      const opened = await sessions.openSession(request(createLarkAgentBotLabels(bot())));
      expect((await credentialProfile(opened.env)).config.apps[0].users).toEqual([
        { userOpenId: "ou_custom" },
      ]);
      expect(opened.env.LARKSUITE_CLI_DATA_DIR).toBe(dataDir);
    } finally {
      sessions.closeSession("agent-a");
    }
  });

  test.each(["", "relative/data", "~/data", "/bad\u0000data", "/bad\u200bdata", "/bad\u202edata"])(
    "falls back for empty or invalid DATA_DIR %j without reusing the inherited value",
    async (value) => {
      vi.stubEnv("LARKSUITE_CLI_DATA_DIR", dataDir);
      const opened = await openProfile({ LARKSUITE_CLI_DATA_DIR: value });
      expect(opened.users).toEqual([{ userOpenId: "ou_default" }]);
      expect(opened.env.LARKSUITE_CLI_DATA_DIR).toBe(value);
    },
  );

  test("uses the session HOME for defaults and retains it in the launch environment", async () => {
    const sessionHome = path.join(userHome, "session-home");
    const sessionDir = path.join(sessionHome, ".local", "share", "lark-cli");
    await mkdir(sessionDir, { recursive: true });
    await writeFile(path.join(sessionDir, "cli_a_ou_session.enc"), "opaque-session");
    const opened = await openProfile({ HOME: sessionHome });
    expect(opened.users).toEqual([{ userOpenId: "ou_session" }]);
    expect(opened.env.HOME).toBe(sessionHome);
  });

  test("ignores XDG_DATA_HOME as the native CLI does", async () => {
    const opened = await openProfile({ XDG_DATA_HOME: dataDir });
    expect(opened.users).toEqual([{ userOpenId: "ou_default" }]);
  });

  test("keeps users empty for a valid custom directory without matching credentials", async () => {
    await rm(path.join(dataDir, "lark-cli", "cli_a_ou_custom.enc"));
    expect((await openProfile({ LARKSUITE_CLI_DATA_DIR: dataDir })).users).toEqual([]);
  });

  test("keeps users empty for a valid missing custom directory instead of scanning defaults", async () => {
    expect(
      (await openProfile({ LARKSUITE_CLI_DATA_DIR: path.join(userHome, "missing", "data") })).users,
    ).toEqual([]);
  });

  test("resolves custom directory symlinks before appending lark-cli", async () => {
    const link = path.join(userHome, "linked-data");
    await symlink(dataDir, link);
    expect((await openProfile({ LARKSUITE_CLI_DATA_DIR: link })).users).toEqual([
      { userOpenId: "ou_custom" },
    ]);
  });

  test("resolves a missing tail through a symlinked ancestor before scanning", async () => {
    const link = path.join(userHome, "linked-home");
    await symlink(userHome, link);
    expect(
      (await openProfile({ LARKSUITE_CLI_DATA_DIR: path.join(link, "missing", "data") })).users,
    ).toEqual([]);
  });

  test("falls back when DATA_DIR contains a dangling symlink as native validation does", async () => {
    const link = path.join(userHome, "dangling-data");
    await symlink(path.join(userHome, "not-created"), link);
    expect((await openProfile({ LARKSUITE_CLI_DATA_DIR: link })).users).toEqual([
      { userOpenId: "ou_default" },
    ]);
  });

  test("preserves errors scanning the selected custom directory", async () => {
    await rm(path.join(dataDir, "lark-cli"), { recursive: true });
    await writeFile(path.join(dataDir, "lark-cli"), "not-a-directory");
    await expect(openProfile({ LARKSUITE_CLI_DATA_DIR: dataDir })).rejects.toMatchObject({
      code: "ENOTDIR",
    });
  });

  test("rescans the current DATA_DIR on session resume", async () => {
    const sessions = withLarkAgentBotSessions(runtime(), () => bot());
    const input = request(createLarkAgentBotLabels(bot()));
    try {
      const first = await sessions.openSession(input);
      expect((await credentialProfile(first.env)).config.apps[0].users).toEqual([
        { userOpenId: "ou_default" },
      ]);
      sessions.sessionLaunched(input.agentId);
      const resumed = await sessions.openSession({
        ...input,
        reason: "resume",
        env: { LARKSUITE_CLI_DATA_DIR: dataDir },
      });
      expect((await credentialProfile(resumed.env)).config.apps[0].users).toEqual([
        { userOpenId: "ou_custom" },
      ]);
    } finally {
      sessions.closeSession(input.agentId);
    }
  });

  test("macOS keeps its native directory even when DATA_DIR is configured", async () => {
    vi.mocked(platform).mockReturnValue("darwin");
    const macDir = path.join(userHome, "Library", "Application Support", "lark-cli");
    await mkdir(macDir, { recursive: true });
    await writeFile(path.join(macDir, "cli_a_ou_mac.enc"), "opaque-mac");
    expect((await openProfile({ LARKSUITE_CLI_DATA_DIR: dataDir })).users).toEqual([
      { userOpenId: "ou_mac" },
    ]);
  });
});
