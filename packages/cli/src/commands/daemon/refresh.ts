import { Command } from "commander";
import { addJsonAndDaemonHostOptions } from "../../utils/command-options.js";
import { withOutput } from "../../output/index.js";
import { connectToDaemon } from "../../utils/client.js";
import type { CommandOptions, OutputSchema, SingleResult } from "../../output/index.js";

export interface DaemonRefreshResult {
  skills: number;
  mcpServers: number;
  updatedSkills: number;
}

export const daemonRefreshSchema: OutputSchema<DaemonRefreshResult> = {
  idField: () => "daemon-resources",
  columns: [
    { header: "SKILLS", field: "skills" },
    { header: "MCP", field: "mcpServers" },
    { header: "UPDATED_SKILLS", field: "updatedSkills" },
  ],
  renderHuman(result) {
    if (result.type !== "single") return "";
    return `已从磁盘刷新 ${result.data.skills} 个技能、${result.data.mcpServers} 个 MCP 服务（更新 ${result.data.updatedSkills} 个技能文件）。`;
  },
};

export async function runDaemonRefreshCommand(
  options: CommandOptions,
  _command: Command,
): Promise<SingleResult<DaemonRefreshResult>> {
  const client = await connectToDaemon({ target: options.daemonTarget });
  try {
    const payload = await client.refreshDaemonResources();
    return {
      type: "single",
      data: {
        skills: payload.skills,
        mcpServers: payload.mcpServers,
        updatedSkills: payload.updatedSkills,
      },
      schema: daemonRefreshSchema,
    };
  } finally {
    await client.close();
  }
}

export function daemonRefreshCommand(): Command {
  return addJsonAndDaemonHostOptions(
    new Command("refresh").description("从磁盘重新加载 daemon 内存中的技能与 MCP 资源"),
  ).action(withOutput(runDaemonRefreshCommand));
}
