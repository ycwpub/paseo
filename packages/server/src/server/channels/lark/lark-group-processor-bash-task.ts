import path from "node:path";
import type pino from "pino";
import type { LarkGroupMessageProcessor } from "@getpaseo/protocol/messages";
import { FileBackedProjectRegistry } from "../../workspace-registry.js";
import {
  resolveManagedProjectSourceDirectory,
  resolveProjectSourceDirectory,
} from "../../project/project-source-directory.js";
import { mkdir } from "node:fs/promises";
import { resolveLarkTargetProjectId } from "./lark-project-target.js";
import { buildLarkPromptVariables } from "./lark-prompt-variables.js";
import { readLarkGroupMessageProcessorProjectVariables } from "./lark-group-message-processor-prompt.js";
import { renderLarkBashTemplate, runLarkGroupProcessorBash } from "./lark-group-processor-bash.js";
import type { LarkGroupMessageProcessorTaskStore } from "./lark-group-message-processor-task-store.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";

export function getLarkGroupProcessorTemplate(processor: LarkGroupMessageProcessor): string {
  return processor.processingType === "bash" ? (processor.bashScript ?? "") : processor.replyPrompt;
}

export class LarkGroupProcessorBashExecutions {
  private stopped = false;
  private readonly blocked = new Map<string, number>();
  private readonly entries = new Map<
    string,
    {
      processorId: string;
      controller: AbortController;
      done: Promise<void>;
    }
  >();

  start(): void {
    this.stopped = false;
  }

  async run(
    taskId: string,
    processorId: string,
    operation: (signal: AbortSignal) => Promise<void>,
  ) {
    if (this.entries.has(taskId)) return true;
    if (this.stopped || this.blocked.has(processorId)) return false;
    const controller = new AbortController();
    let release!: () => void;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.entries.set(taskId, { processorId, controller, done });
    try {
      await operation(controller.signal);
      return true;
    } finally {
      this.entries.delete(taskId);
      release();
    }
  }

  cancelTasks(taskIds: readonly string[]): string[] {
    const owned = taskIds.filter((id) => this.entries.has(id));
    for (const taskId of owned) this.entries.get(taskId)?.controller.abort();
    return owned;
  }

  cancelProcessor(processorId: string): string[] {
    this.blocked.set(processorId, (this.blocked.get(processorId) ?? 0) + 1);
    const ids = [...this.entries]
      .filter(([, entry]) => entry.processorId === processorId)
      .map(([taskId]) => taskId);
    this.cancelTasks(ids);
    return ids;
  }

  resumeProcessor(processorId: string): void {
    const remaining = (this.blocked.get(processorId) ?? 1) - 1;
    if (remaining) this.blocked.set(processorId, remaining);
    else this.blocked.delete(processorId);
  }

  async mutate<T>(
    processorId: string,
    tasks: LarkGroupMessageProcessorTaskStore,
    operation: () => Promise<T>,
  ): Promise<T> {
    const cancelled = this.cancelProcessor(processorId);
    try {
      await tasks.pause(cancelled, new Date().toISOString(), cancelled);
      return await operation();
    } finally {
      await this.wait(cancelled);
      this.resumeProcessor(processorId);
    }
  }

  async wait(taskIds: readonly string[]): Promise<void> {
    await Promise.all(taskIds.map((id) => this.entries.get(id)?.done));
  }

  stop(): string[] {
    this.stopped = true;
    const ids = [...this.entries.keys()];
    this.cancelTasks(ids);
    return ids;
  }
}

export async function resolveLarkGroupProcessorBashCwd(input: {
  processor: LarkGroupMessageProcessor;
  paseoHome: string;
  logger: pino.Logger;
}): Promise<string> {
  const projectId = resolveLarkTargetProjectId(input.processor.target, input.paseoHome);
  if (!projectId) {
    const cwd = input.processor.target.cwd?.trim();
    if (!cwd) throw new Error("Bash 处理器未配置 Project 工作目录");
    return path.resolve(cwd);
  }
  const registry = new FileBackedProjectRegistry(
    path.join(input.paseoHome, "projects", "projects.json"),
    input.logger,
  );
  const project = await registry.get(projectId);
  if (!project) throw new Error("Bash 处理器配置的 Project 不存在");
  const source = resolveProjectSourceDirectory({ paseoHome: input.paseoHome, project });
  if (source.kind === "managed") {
    await mkdir(resolveManagedProjectSourceDirectory(input.paseoHome, projectId), {
      recursive: true,
    });
  }
  return source.path;
}

export async function executeLarkGroupProcessorBashTask(input: {
  taskId: string;
  processor: LarkGroupMessageProcessor;
  event: NormalizedLarkMessageEvent;
  supplementalEvents: readonly NormalizedLarkMessageEvent[];
  chatName: string | null;
  paseoHome: string;
  logger: pino.Logger;
  tasks: LarkGroupMessageProcessorTaskStore;
  signal: AbortSignal;
  isCurrent: () => boolean;
}): Promise<void> {
  const { processor, isCurrent, signal } = input;
  try {
    const variables = await buildLarkPromptVariables({
      event: input.event,
      supplementalEvents: input.supplementalEvents,
      chatName: input.chatName,
      name: processor.name,
      promptVariables: processor.promptVariables,
      projectVariables: await readLarkGroupMessageProcessorProjectVariables(input),
    });
    // AI historically uses empty strings for missing optional metadata. Bash's
    // explicit variable contract instead rejects references to absent data.
    variables.chat_name = input.chatName ?? undefined;
    variables.sender_open_id = input.event.openId || undefined;
    variables.sender_name =
      input.event.displayName && input.event.displayName !== "Lark user"
        ? input.event.displayName
        : undefined;
    variables.message_time =
      input.event.createTime !== null && Number.isFinite(input.event.createTime)
        ? variables.message_time
        : undefined;
    variables.message_id = input.event.messageId || undefined;
    variables.chat_id = input.event.chatId || undefined;
    if (!isCurrent()) return;
    const script = renderLarkBashTemplate(processor.bashScript ?? "", variables);
    const cwd = await resolveLarkGroupProcessorBashCwd(input);
    if (!isCurrent()) return;
    const result = await runLarkGroupProcessorBash({ script, cwd, signal });
    await input.tasks.completeBash(input.taskId, result, new Date().toISOString(), isCurrent);
  } catch (error) {
    await input.tasks.completeBash(
      input.taskId,
      {
        stdout: "",
        stderr: "",
        exitCode: null,
        error: error instanceof Error ? error.message : String(error),
      },
      new Date().toISOString(),
      isCurrent,
    );
  }
}
