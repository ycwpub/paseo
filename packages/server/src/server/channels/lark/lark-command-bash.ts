import path from "node:path";
import { stat } from "node:fs/promises";
import type pino from "pino";
import type { LarkCommandConfigCreateInput } from "@getpaseo/protocol/channel/lark/command-types";
import type { ProjectRegistry, WorkspaceRegistry } from "../../workspace-registry.js";
import { resolveProjectSourceDirectory } from "../../project/project-source-directory.js";
import type { LarkCommandRunInput } from "./lark-command-runtime.js";
import { buildLarkPromptVariables } from "./lark-prompt-variables.js";
import { readLarkGroupMessageProcessorProjectVariables } from "./lark-group-message-processor-prompt.js";
import { renderLarkBashTemplate, runLarkGroupProcessorBash } from "./lark-group-processor-bash.js";

export function larkCommandBashRunner(host: {
  paseoHome: string;
  logger: pino.Logger;
  getProject?: ProjectRegistry["get"];
  getWorkspace?: WorkspaceRegistry["get"];
}) {
  async function cwd(config: LarkCommandConfigCreateInput) {
    const id = config.target.projectId;
    const project = id ? await host.getProject?.(id) : null;
    if (!project || project.archivedAt) throw new Error("指令任务 Project 不可用");
    const root = resolveProjectSourceDirectory({ paseoHome: host.paseoHome, project }).path;
    if (!config.target.cwd || path.resolve(config.target.cwd) !== path.resolve(root))
      throw new Error("指令任务 Project 目录不匹配");
    if (!(await stat(root).catch(() => null))?.isDirectory())
      throw new Error("指令任务 Project 目录不存在");
    if (config.target.workspaceId) {
      const workspace = await host.getWorkspace?.(config.target.workspaceId);
      if (
        !workspace ||
        workspace.archivedAt ||
        workspace.projectId !== id ||
        path.resolve(workspace.cwd) !== path.resolve(root)
      )
        throw new Error("指令任务工作区与 Project 不匹配或不可用");
    }
    return root;
  }
  return {
    async validate(config: LarkCommandConfigCreateInput) {
      if (!config.bashScript?.trim()) throw new Error("请输入 Bash 脚本");
      await cwd(config);
    },
    async run(input: LarkCommandRunInput) {
      const { admission, event } = input;
      const config = input.execution.configurationSnapshot;
      const directory = await admission.wait(cwd(config));
      const variables = await admission.wait(
        buildLarkPromptVariables({
          event,
          supplementalEvents: [],
          chatName: event.topicName || null,
          name: config.name,
          promptVariables: config.promptVariables,
          projectVariables: await admission.wait(
            readLarkGroupMessageProcessorProjectVariables({
              processor: config,
              paseoHome: host.paseoHome,
              logger: host.logger,
            }),
          ),
        }),
      );
      variables.chat_name = event.topicName || undefined;
      variables.sender_open_id = event.openId || undefined;
      variables.sender_name = event.displayName || undefined;
      variables.message_time = event.createTime === null ? undefined : variables.message_time;
      const script = renderLarkBashTemplate(config.bashScript ?? "", variables);
      admission.assertActive();
      return runLarkGroupProcessorBash({ script, cwd: directory, signal: admission.signal });
    },
  };
}
