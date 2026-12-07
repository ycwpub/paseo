import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { ClaudeOptions } from "./query.js";
import type { PaseoToolCatalog } from "../../tools/types.js";
import {
  MANAGED_CLAUDE_BROWSER_SERVER,
  MANAGED_CLAUDE_BROWSER_TOOL,
  MANAGED_CLAUDE_TOOLS,
  type ManagedModelLease,
} from "../../../project-call-permissions/managed-model-gateway.js";
import { PROJECT_NETWORK_ENV } from "../../../../utils/project-network-process.js";
import { execCommand } from "../../../../utils/spawn.js";
import { LARK_TASK_CLI_ENV_KEYS } from "../../../channels/lark/lark-agent-bot-binding.js";

// Restricted mode changes between native releases. Opt in only the version
// exercised with the SDK and Project isolation.
const VERIFIED_CLAUDE_VERSION = "2.1.260";
export const MANAGED_CLAUDE_DEFAULT_MODEL = "claude-sonnet-4-6";
const NATIVE_TOOLS = new Set<string>(MANAGED_CLAUDE_TOOLS);

export function managedClaudeBrowser(catalog?: PaseoToolCatalog) {
  const commands = [...(catalog?.tools.values() ?? [])].filter(
    (definition) => definition.managedExecution === "project_browser",
  );
  if (!catalog || !commands.length) return undefined;
  const actionNames = commands.map(({ name }) => name);
  return createSdkMcpServer({
    name: MANAGED_CLAUDE_BROWSER_SERVER,
    tools: [
      tool(
        "browser",
        "Use the managed Paseo browser for this agent's workspace. Use describe to get a command's arguments.",
        {
          action: z.enum(["describe", ...actionNames]),
          arguments: z.record(z.string(), z.unknown()).optional(),
        },
        async ({ action, arguments: input }) => {
          if (action === "describe") {
            const descriptors = commands
              .filter(({ name }) => input?.name === undefined || name === input.name)
              .map(({ name, description, inputSchema }) => ({
                name,
                description,
                inputSchema: inputSchema
                  ? z.toJSONSchema(
                      inputSchema instanceof z.ZodType ? inputSchema : z.object(inputSchema),
                      { io: "input", unrepresentable: "any" },
                    )
                  : undefined,
              }));
            return { content: [{ type: "text", text: JSON.stringify(descriptors) }] };
          }
          const definition = catalog.getTool(action);
          if (definition?.managedExecution !== "project_browser") {
            return {
              content: [{ type: "text", text: "Managed browser tool unavailable." }],
              isError: true,
            };
          }
          const result = await catalog.executeTool(action, input ?? {});
          const content = result.content.flatMap(
            (
              block,
            ): Array<
              { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
            > => {
              if (block.type === "text" && typeof block.text === "string") {
                return [{ type: "text", text: block.text }];
              }
              if (
                block.type === "image" &&
                typeof block.data === "string" &&
                typeof block.mimeType === "string"
              ) {
                return [{ type: "image", data: block.data, mimeType: block.mimeType }];
              }
              return [];
            },
          );
          return { content, isError: result.isError };
        },
      ),
    ],
    alwaysLoad: true,
  });
}

export async function managedClaudeEnvironment(input: {
  executable: string;
  cwd: string;
  stateDir: string;
  launchEnv?: Record<string, string>;
  lease: ManagedModelLease;
}): Promise<NodeJS.ProcessEnv> {
  const { executable, cwd, stateDir, launchEnv, lease } = input;
  if (
    launchEnv?.[PROJECT_NETWORK_ENV.enabled] !== "1" ||
    Number(new URL(lease.baseUrl).port) !== Number(launchEnv[PROJECT_NETWORK_ENV.proxyPort])
  ) {
    throw new Error("Managed Claude requires Project process isolation");
  }
  // No inherited credentials, provider overrides, user runtime settings, or loader hooks.
  const env = {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: stateDir,
    TMPDIR: stateDir,
    CLAUDE_CONFIG_DIR: stateDir,
    DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1",
    CLAUDE_CODE_DISABLE_TERMINAL_TITLE: "1",
    ...Object.fromEntries(
      Object.values(PROJECT_NETWORK_ENV).flatMap((key) =>
        launchEnv[key] === undefined ? [] : [[key, launchEnv[key]]],
      ),
    ),
    ...(launchEnv.LARKSUITE_CLI_CONFIG_DIR && launchEnv.LARKSUITE_CLI_PROFILE
      ? {
          ...Object.fromEntries(LARK_TASK_CLI_ENV_KEYS.map((key) => [key, ""])),
          LARKSUITE_CLI_CONFIG_DIR: launchEnv.LARKSUITE_CLI_CONFIG_DIR,
          LARKSUITE_CLI_PROFILE: launchEnv.LARKSUITE_CLI_PROFILE,
          LARKSUITE_CLI_DEFAULT_AS: "bot",
          LARKSUITE_CLI_STRICT_MODE: "bot",
        }
      : {}),
  };
  const version = await execCommand(executable, ["--version"], {
    cwd,
    env,
    envMode: "internal",
    shell: false,
    timeout: 5_000,
  });
  if (version.stdout.trim().split(/\s+/)[0] !== VERIFIED_CLAUDE_VERSION) {
    throw new Error(`Managed mode requires verified Claude Code ${VERIFIED_CLAUDE_VERSION}`);
  }
  return { ...env, ANTHROPIC_BASE_URL: lease.baseUrl, ANTHROPIC_API_KEY: lease.key };
}

export function managedClaudeOptions(
  options: Pick<
    ClaudeOptions,
    | "cwd"
    | "model"
    | "thinking"
    | "effort"
    | "pathToClaudeCodeExecutable"
    | "resume"
    | "sessionId"
    | "systemPrompt"
    | "persistSession"
    | "stderr"
    | "canUseTool"
    | "hooks"
    | "env"
    | "permissionMode"
    | "disallowedTools"
  >,
  browser?: ReturnType<typeof managedClaudeBrowser>,
): ClaudeOptions {
  return {
    ...options,
    includePartialMessages: true,
    settingSources: [],
    strictMcpConfig: true,
    mcpServers: browser ? { [MANAGED_CLAUDE_BROWSER_SERVER]: browser } : {},
    tools: [...MANAGED_CLAUDE_TOOLS],
    extraArgs: { restricted: null, "disable-slash-commands": null },
    canUseTool: async (name, input, context) => {
      if (browser && name === MANAGED_CLAUDE_BROWSER_TOOL) {
        return { behavior: "allow", updatedInput: input };
      }
      if (!NATIVE_TOOLS.has(name) || !options.canUseTool) {
        return { behavior: "deny", message: "Tool unavailable in managed mode" };
      }
      return options.canUseTool(name, input, context);
    },
  };
}
