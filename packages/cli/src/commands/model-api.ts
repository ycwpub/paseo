import { Command } from "commander";
import { resolveModelApiStatusFromEnv, type ModelApiStatusView } from "@getpaseo/server/extensions";
import { withOutput, type OutputSchema, type SingleResult } from "../output/index.js";
import { addJsonOption } from "../utils/command-options.js";

/**
 * 状态数据承载对象（非联合类型，避免 AnyCommandResult 的分配式泛型拆散）。
 * 启用时 view 为脱敏视图；未启用时 enabled 为 false、view 为 null。
 */
interface ModelApiStatusData {
  enabled: boolean;
  view: ModelApiStatusView | null;
}

const schema: OutputSchema<ModelApiStatusData> = {
  // 未启用时无 provider 可作 id，退化为固定占位符避免崩溃。
  idField: (data) => (data.enabled && data.view ? data.view.provider : "model-api-disabled"),
  columns: [
    {
      header: "Provider",
      field: (data) => (data.view ? data.view.provider : "-"),
    },
    {
      header: "受支持",
      field: (data) => (data.view ? data.view.providerSupported : "-"),
    },
  ],
  // JSON 输出：启用时输出脱敏视图，未启用时输出 { enabled: false }。
  serialize: (data) => (data.enabled && data.view ? data.view : { enabled: false }),
  renderHuman: (result) => {
    const data = result.type === "single" ? result.data : null;
    if (data === null || !data.enabled || data.view === null) {
      return "模型 API 未启用（缺少 PASEO_MODEL_API_* 配置）";
    }
    return JSON.stringify(data.view, null, 2);
  },
};

export async function runModelApiStatus(): Promise<SingleResult<ModelApiStatusData>> {
  try {
    const view = resolveModelApiStatusFromEnv();
    return {
      type: "single" as const,
      data: view === null ? { enabled: false, view: null } : { enabled: true, view },
      schema,
    };
  } catch (error) {
    // 纯读命令，无敏感上下文，可透传中文信息。
    throw {
      code: "MODEL_API_STATUS_FAILED",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

/** `model-api status` 子命令；配置为环境变量驱动，仅提供只读脱敏状态入口。 */
export function createModelApiCommand(): Command {
  const command = new Command("model-api").description("模型 API 配置状态（只读，脱敏）（B17）");
  addJsonOption(command.command("status").description("查看模型 API 配置状态（脱敏）")).action(
    withOutput(() => runModelApiStatus()),
  );
  return command;
}
