import { lstat, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, platform, tmpdir } from "node:os";
import path from "node:path";
import type { PluginSessionsRuntime } from "../../plugins/agent-tools.js";
import type { StoredLarkChannelBot } from "./lark-channel-store.js";
import { requireLarkTaskBotIdentity } from "./lark-task-bot-identity.js";

const BOT_ID_LABEL = "paseo.lark.botId";
const APP_ID_LABEL = "paseo.lark.appId";

// Pin the application, while letting CLI/Skill requirements select its user identity.
export const LARK_TASK_CLI_IDENTITY = { defaultAs: "bot", strictMode: "off" } as const;
export const LARK_TASK_CLI_IDENTITY_ENV = {
  LARKSUITE_CLI_DEFAULT_AS: LARK_TASK_CLI_IDENTITY.defaultAs,
  LARKSUITE_CLI_STRICT_MODE: LARK_TASK_CLI_IDENTITY.strictMode,
} as const;

// The native CLI profile mints and renews its own bot tokens. Mask the env
// credential provider, which otherwise takes precedence and does not mint TATs.
export const LARK_TASK_CLI_ENV_KEYS = [
  "LARK_CLI_APP_ID",
  "LARK_CLI_APP_SECRET",
  "FEISHU_APP_ID",
  "FEISHU_APP_SECRET",
  "FEISHU_BOT_APP_ID",
  "FEISHU_BOT_APP_SECRET",
  "LARKSUITE_CLI_CONFIG_DIR",
  "LARKSUITE_CLI_PROFILE",
  "LARKSUITE_CLI_APP_ID",
  "LARKSUITE_CLI_APP_SECRET",
  "LARKSUITE_CLI_BRAND",
  "LARKSUITE_CLI_DEFAULT_AS",
  "LARKSUITE_CLI_STRICT_MODE",
  "LARKSUITE_CLI_USER_ACCESS_TOKEN",
  "LARKSUITE_CLI_TENANT_ACCESS_TOKEN",
  "LARKSUITE_CLI_TENANT_ACCESS_TOKEN_SOURCE",
  "LARKSUITE_CLI_AUTH_PROXY",
] as const;

export function createLarkAgentBotLabels(
  bot: Pick<StoredLarkChannelBot, "id" | "config">,
): Record<string, string> {
  requireLarkTaskBotIdentity({ task: { botId: bot.id }, configuredBotId: bot.id, bot });
  return {
    "lark.botId": bot.id,
    [BOT_ID_LABEL]: bot.id,
    [APP_ID_LABEL]: bot.config.appId!,
  };
}

export function hasLarkAgentBotBinding(
  labels: Readonly<Record<string, string>>,
  bot: Pick<StoredLarkChannelBot, "id" | "config">,
): boolean {
  return labels[BOT_ID_LABEL] === bot.id && labels[APP_ID_LABEL] === bot.config.appId;
}

interface LarkTaskCliUser {
  userOpenId: string;
}

async function larkTaskCliCredentialDir(env: NodeJS.ProcessEnv): Promise<string> {
  const home = env.HOME || homedir();
  if (platform() !== "linux") {
    return path.join(home, "Library", "Application Support", "lark-cli");
  }
  const fallback = path.join(home, ".local", "share", "lark-cli");
  const dataDir = env.LARKSUITE_CLI_DATA_DIR;
  // Match native CLI StorageDir / SafeEnvDirPath, including accepted tabs/newlines
  // and nearest-existing-ancestor symlink resolution. XDG_DATA_HOME is not used.
  const hasInvalidChars = Array.from(dataDir ?? "").some((char) => {
    const code = char.codePointAt(0)!;
    return (
      (code < 0x20 && code !== 0x09 && code !== 0x0a) ||
      code === 0x7f ||
      (code >= 0x200b && code <= 0x200d) ||
      code === 0xfeff ||
      (code >= 0x2028 && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    );
  });
  if (!dataDir || !path.isAbsolute(dataDir) || hasInvalidChars) return fallback;
  let ancestor = path.normalize(dataDir);
  const tail: string[] = [];
  while (!(await lstat(ancestor).catch(() => null))) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) return path.join(ancestor, ...tail, "lark-cli");
    tail.unshift(path.basename(ancestor));
    ancestor = parent;
  }
  try {
    return path.join(await realpath(ancestor), ...tail, "lark-cli");
  } catch {
    return fallback;
  }
}

async function findLarkTaskCliUsers(
  appId: string,
  env: NodeJS.ProcessEnv,
): Promise<LarkTaskCliUser[]> {
  const credentialDir = await larkTaskCliCredentialDir(env);
  const userOpenIds: string[] = [];
  try {
    const entries = await readdir(credentialDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const match = /^(.+)_(ou_[a-zA-Z0-9]+)\.enc$/.exec(entry.name);
      if (match?.[1] === appId) userOpenIds.push(match[2]!);
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  return userOpenIds.sort().map((userOpenId) => ({ userOpenId }));
}

/**
 * Resolve credentials after plugin callbacks so neither launchEnv nor the plugin
 * runtime's saved open result contains them. Manager session opens resolve again.
 */
export function withLarkAgentBotSessions(
  runtime: PluginSessionsRuntime,
  getBot: (botId: string) => StoredLarkChannelBot | null,
  onCleanupError: (error: unknown) => void = () => {},
): PluginSessionsRuntime {
  const pending = new Map<string, string>();
  const running = new Map<string, string>();
  const cleanup = (dir: string | undefined) => {
    if (dir) void rm(dir, { recursive: true, force: true }).catch(onCleanupError);
  };
  return {
    async openSession(request) {
      if (request.purpose === "history") return runtime.openSession(request);
      const appId = request.labels[APP_ID_LABEL];
      const botId = request.labels[BOT_ID_LABEL];
      if ((request.labels["lark.botId"] || botId || appId) && (!appId || !botId)) {
        throw new Error("任务缺少受保护的飞书机器人绑定，请创建新任务");
      }
      const resolveBot = () =>
        requireLarkTaskBotIdentity({
          task: { botId: botId ?? "", botAppId: appId },
          configuredBotId: botId ?? "",
          bot: botId ? getBot(botId) : null,
        });
      if (appId) resolveBot();
      const opened = await runtime.openSession(request);
      if (!appId) return opened;
      const bot = resolveBot();
      const cliEnv = { ...process.env, ...opened.env };
      const dir = await mkdtemp(path.join(tmpdir(), "paseo-lark-cli-"));
      try {
        const users = await findLarkTaskCliUsers(appId, cliEnv);
        const secretFile = path.join(dir, "app-secret");
        await writeFile(secretFile, bot.config.appSecret!, { mode: 0o600 });
        await writeFile(
          path.join(dir, "config.json"),
          JSON.stringify({
            currentApp: appId,
            apps: [
              {
                appId,
                appSecret: { source: "file", id: secretFile },
                brand: bot.config.domain,
                ...LARK_TASK_CLI_IDENTITY,
                users,
              },
            ],
          }),
          { mode: 0o600 },
        );
        resolveBot();
        cleanup(pending.get(request.agentId));
        pending.set(request.agentId, dir);
        return {
          ...opened,
          appendSystemPrompt: [
            ...(opened.appendSystemPrompt ?? []),
            "本飞书任务已绑定原始机器人和应用。当前会话原生 shell 中的 lark-cli、继承同一 LARKSUITE_CLI_CONFIG_DIR / LARKSUITE_CLI_PROFILE 的 bytedcli lark 和 life-settle-ai-assistant 使用该独立 Profile；机器人令牌由原生 CLI 自动续期。默认使用任务机器人身份；机器人能力不足，或 CLI 或 Skill 要求用户身份时，允许使用同一应用下的已授权用户身份（--as user）。缺少用户授权时按原生 CLI 或 Skill 的授权流程处理，不能假定已授权。禁止使用其他机器人、其他应用、覆盖 Profile 或重新 config init；闭环工具须保留此绑定和既有操作权限，能力或权限不足时保留真实错误。paseo lark history 与 paseo substitute reply 保持受控入口。宿主终端、子 Agent 和独立 MCP 不自动继承绑定。",
          ],
          env: {
            ...opened.env,
            HOME: cliEnv.HOME || homedir(),
            LARKSUITE_CLI_DATA_DIR: cliEnv.LARKSUITE_CLI_DATA_DIR ?? "",
            ...Object.fromEntries(LARK_TASK_CLI_ENV_KEYS.map((key) => [key, ""])),
            LARKSUITE_CLI_CONFIG_DIR: dir,
            LARKSUITE_CLI_PROFILE: appId,
            ...LARK_TASK_CLI_IDENTITY_ENV,
          },
        };
      } catch (error) {
        await rm(dir, { recursive: true, force: true });
        throw error;
      }
    },
    sessionLaunched(agentId) {
      const dir = pending.get(agentId);
      if (dir) {
        cleanup(running.get(agentId));
        running.set(agentId, dir);
        pending.delete(agentId);
      }
      runtime.sessionLaunched(agentId);
    },
    sessionLaunchFailed(agentId) {
      cleanup(pending.get(agentId));
      pending.delete(agentId);
      runtime.sessionLaunchFailed(agentId);
    },
    refreshSession: (agentId, options) => runtime.refreshSession(agentId, options),
    sessionTools: (agentId) => runtime.sessionTools(agentId),
    closeSession(agentId) {
      cleanup(pending.get(agentId));
      cleanup(running.get(agentId));
      pending.delete(agentId);
      running.delete(agentId);
      runtime.closeSession(agentId);
    },
    callTool: (...args) => runtime.callTool(...args),
  };
}
