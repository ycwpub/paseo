import { chmod, readFile, copyFile } from "node:fs/promises";
import path from "node:path";
import type { ArkAgent, ArkConnection } from "@getpaseo/protocol/ark-models";
import { normalizeArkConnection } from "@getpaseo/protocol/ark-model-normalization";
import { projectArkAgentSettings } from "@getpaseo/protocol/ark-agent-settings";
import { findExecutable } from "../../executable-resolution/executable-resolution.js";
import { buildArkNativeLaunch } from "../ark/ark-native-config.js";
import { writePrivateFileAtomic } from "../private-files.js";
import { resolveModelTransport } from "./transport.js";

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
export async function writeGatewayProfile(
  provider: ArkConnection,
  agent: ArkAgent,
  directory: string,
  userHome: string,
  makeDefault: boolean,
  modelId?: string,
) {
  const normalized = normalizeArkConnection(provider);
  const selectedId = modelId ?? normalized.defaultModelId ?? Object.keys(normalized.models)[0]!;
  const model = normalized.models[selectedId];
  if (!model) throw new Error("请先添加模型。");
  const connection = projectArkAgentSettings(
    {
      ...normalized,
      endpoint: model.endpoint,
      name: model.name,
      contextWindow: model.contextWindow,
      metadata: model.metadata,
    },
    model,
    agent,
  );
  const transport = await resolveModelTransport(connection, agent, { directory });
  const binary = await findExecutable(agent);
  if (!binary) throw new Error(`未安装 ${agent} CLI。`);
  const home = path.join(directory, "profiles", provider.id, ...(modelId ? [modelId] : []), agent);
  const launch = buildArkNativeLaunch(connection, agent, { ...transport, home, binary });
  for (const [file, contents] of Object.entries(launch.files))
    await writePrivateFileAtomic(file, contents);
  const env = Object.entries(launch.env).map(([key, value]) =>
    value === undefined ? "unset " + key : "export " + key + "=" + quote(value),
  );
  const file = path.join(home, "start.command");
  await writePrivateFileAtomic(
    file,
    "#!/bin/sh\n" +
      env.join("\n") +
      "\nexec " +
      [binary, ...launch.args].map(quote).join(" ") +
      ' "$@"\n',
  );
  await chmod(file, 0o700);
  if (makeDefault) {
    if (agent !== "claude")
      throw new Error("默认配置同步目前支持 Claude；其他 Agent 请使用独立启动文件。");
    const settings = path.join(userHome, ".claude", "settings.json");
    let previous: Record<string, unknown> = {};
    try {
      previous = JSON.parse(await readFile(settings, "utf8"));
      if (!previous || Array.isArray(previous) || typeof previous !== "object")
        throw new Error("Claude 配置不是 JSON 对象。");
      if (
        previous.env !== undefined &&
        (!previous.env || typeof previous.env !== "object" || Array.isArray(previous.env))
      )
        throw new Error("Claude env 配置不是 JSON 对象。");
      await copyFile(settings, settings + ".model-gateway-backup-" + Date.now());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const merged = { ...(previous.env as Record<string, unknown>) };
    for (const [key, value] of Object.entries(launch.env)) {
      if (value === undefined) delete merged[key];
      else merged[key] = value;
    }
    await writePrivateFileAtomic(settings, JSON.stringify({ ...previous, env: merged }, null, 2));
  }
  return file;
}
