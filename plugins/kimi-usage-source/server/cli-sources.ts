import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  hashAccountKey,
  type UsageReport,
  type UsageSourceRegistration,
} from "@getpaseo/plugin/server/usage";
import { AidenClaudeQuotaProvider, AidenCodexQuotaProvider } from "./aiden.js";
import { TraeCliQuotaProvider } from "./traecli.js";

const inputSchema = z.object({ command: z.string().min(1) }).strict();

interface CliUsageProvider {
  fetchUsage(): Promise<UsageReport>;
}

interface CliUsageSourceOptions {
  id: string;
  label: string;
  binary: string;
  envKey: string;
  create(command: string, cacheFilePath: string): CliUsageProvider;
}

function cliUsageSource(options: CliUsageSourceOptions): UsageSourceRegistration {
  const providers = [options.id, options.id.replaceAll("-", "_")];
  const instances = new Map<string, CliUsageProvider>();
  const defaultCommand = process.env[options.envKey] || options.binary;
  const paseoHome = process.env.PASEO_HOME || join(homedir(), ".paseo");
  return {
    id: options.id,
    label: options.label,
    providers,
    input: inputSchema,
    async discover(scope) {
      if (scope.kind === "session" && !providers.includes(scope.provider)) return [];
      const env = scope.kind === "session" ? scope.env : process.env;
      const command = env[options.envKey] || defaultCommand;
      return [{ key: hashAccountKey(command), provider: options.id, input: { command } }];
    },
    async fetch(input) {
      const { command } = inputSchema.parse(input);
      let provider = instances.get(command);
      if (!provider) {
        const suffix = command === defaultCommand ? "" : `-${hashAccountKey(command)}`;
        const cacheFilePath = join(
          paseoHome,
          "cache",
          "provider-usage",
          `${options.id}${suffix}.json`,
        );
        provider = options.create(command, cacheFilePath);
        instances.set(command, provider);
      }
      return provider.fetchUsage();
    },
  };
}

export function extendedCliUsageSources(): UsageSourceRegistration[] {
  return [
    cliUsageSource({
      id: "aiden-codex",
      label: "Aiden Codex",
      binary: "aiden",
      envKey: "AIDEN_BIN",
      create: (command, cacheFilePath) => new AidenCodexQuotaProvider({ command, cacheFilePath }),
    }),
    cliUsageSource({
      id: "aiden-claude",
      label: "Aiden Claude",
      binary: "aiden",
      envKey: "AIDEN_BIN",
      create: (command, cacheFilePath) => new AidenClaudeQuotaProvider({ command, cacheFilePath }),
    }),
    cliUsageSource({
      id: "traecli",
      label: "TRAE CLI",
      binary: "traecli",
      envKey: "TRAECLI_BIN",
      create: (command) => new TraeCliQuotaProvider({ command }),
    }),
  ];
}
