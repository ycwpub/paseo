import { Command } from "commander";
import {
  withOutput,
  type CommandOptions,
  type OutputSchema,
  type SingleResult,
} from "../../output/index.js";
import { addJsonAndDaemonHostOptions } from "../../utils/command-options.js";
import { buildDaemonConnectionCommandError, connectToDaemon } from "../../utils/client.js";

interface RefreshResult {
  modes: number;
}

const refreshSchema: OutputSchema<RefreshResult> = {
  idField: () => "lark-substitute-modes",
  columns: [{ header: "MODES", field: "modes" }],
  renderHuman(result) {
    if (result.type !== "single") return "";
    return `已从磁盘刷新 ${result.data.modes} 个飞书替身模式。`;
  },
};

export async function runLarkRefreshCommand(
  options: CommandOptions,
  _command: Command,
): Promise<SingleResult<RefreshResult>> {
  const client = await connectToDaemon({ target: options.daemonTarget }).catch((error: unknown) => {
    throw buildDaemonConnectionCommandError({ target: options.daemonTarget, error });
  });
  try {
    const payload = await client.refreshLarkSubstituteModes();
    if (payload.error) throw { code: "LARK_REFRESH_FAILED", message: payload.error };
    return {
      type: "single",
      data: { modes: payload.modes.length },
      schema: refreshSchema,
    };
  } finally {
    await client.close().catch(() => undefined);
  }
}

export function createLarkRefreshCommand(): Command {
  return addJsonAndDaemonHostOptions(
    new Command("refresh").description("从存储重新加载飞书替身模式配置到 daemon 内存"),
  ).action(withOutput(runLarkRefreshCommand));
}
