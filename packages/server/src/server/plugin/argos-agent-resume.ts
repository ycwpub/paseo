import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { AlertTaskOriginalResources } from "@getpaseo/protocol/messages";
import { ReceiptSchema } from "./argos-agent-receipt-schema.js";
import {
  alertTaskAgentEnvironment,
  type AlertTroubleshooterAgentStageInput,
  type AlertTroubleshooterRecordExecutionInput,
} from "./alert-troubleshooter-agent-execution.js";
import {
  argosAgentArtifactPaths,
  writeArgosJsonAtomic,
  type ArgosAgentArtifactPaths,
} from "./argos-agent-artifact-store.js";
import { AlertTroubleshooterPendingError } from "./alert-troubleshooter-failure-policy.js";
import { originalTaskResources } from "./alert-task-auth-diagnostics.js";
import type { AlertTroubleshooterQueueItem } from "./alert-troubleshooter-queue-store.js";

export function originalArgosTaskContext(item: AlertTroubleshooterQueueItem) {
  const resources = item.originalResources;
  if (!resources?.resultDirectory && !item.agentId && item.attempts <= 1) return null;
  const refs = resources?.recordWorkflowRefs;
  if (
    !resources?.originalArtifactAttempt ||
    !resources.workspaceId ||
    !resources.workspaceCwd ||
    !resources.resultDirectory ||
    !resources.workItemsFile ||
    !refs ||
    Object.values(refs).some((value) => !value.trim())
  )
    blocked("原 Workspace、认领或 artifact attempt 未知");
  const agent = resources.stageAgents?.find(
    (stage) => stage.stage === "investigation" && stage.round === 1,
  );
  if (item.agentId && agent?.agentId !== item.agentId) blocked("原排查 Agent 来源不匹配");
  return {
    closeContext: refs,
    wikiTarget: { spaceId: refs.targetSpaceId, parentNodeToken: refs.parentWikiToken },
  };
}

export { ReceiptSchema } from "./argos-agent-receipt-schema.js";
type Receipts = z.infer<typeof ReceiptSchema>;

const WorkItemReferenceSchema = z
  .array(
    z.object({
      record_id: z.string(),
      result_id: z.string(),
      base_token: z.string(),
      table_id: z.string(),
      parent_wiki_token: z.string(),
      target_space_id: z.string(),
      troubleshooting_sop_doc: z.string().trim().min(1),
    }),
  )
  .length(1);

function blocked(detail: string): never {
  throw new AlertTroubleshooterPendingError(
    `[authorization] 原 Argos 产物来源无法验证：${detail}`,
    "task_original_resource_unknown",
  );
}

async function hashes(files: string[]): Promise<Record<string, string>> {
  return Object.fromEntries(
    await Promise.all(
      files.map(async (file) => [
        file,
        createHash("sha256")
          .update(await readFile(file))
          .digest("hex"),
      ]),
    ),
  );
}

function assertOriginalArtifactLocations(input: {
  original: AlertTaskOriginalResources | undefined;
  paths: ArgosAgentArtifactPaths;
  execution: AlertTroubleshooterRecordExecutionInput;
}) {
  const { original, paths, execution } = input;
  if (
    original?.resultDirectory !== paths.runDirectory ||
    original.workItemsFile !== paths.workItems ||
    original.workspaceId !== execution.workspace.workspaceId ||
    original.workspaceCwd !== execution.workspace.cwd ||
    !original.recordWorkflowRefs ||
    !isDeepStrictEqual(original.recordWorkflowRefs, execution.closeContext) ||
    original.attributionRecordRoot?.url !== execution.config.attributionRecordRoot
  )
    blocked("目录、Workspace 或原认领引用不匹配");
}

async function readOriginalReceipts(input: {
  execution: AlertTroubleshooterRecordExecutionInput;
  resultId: string;
  resources: AlertTaskOriginalResources;
  file: string;
}): Promise<Receipts> {
  const { execution, resultId, resources, file } = input;
  const original = execution.item.originalResources;
  if (!original) blocked("原资源未知");
  let receipts: Receipts;
  try {
    receipts = ReceiptSchema.parse(JSON.parse(await readFile(file, "utf8")));
  } catch {
    blocked("运行清单缺失或无效");
  }
  if (
    receipts.taskId !== execution.item.id ||
    receipts.resultId !== resultId ||
    !isDeepStrictEqual(receipts.resources, resources)
  )
    blocked("运行清单不匹配");
  const investigation = original.stageAgents?.find(
    (agent) => agent.stage === "investigation" && agent.round === 1,
  );
  if (execution.item.agentId && investigation?.agentId !== execution.item.agentId)
    blocked("原排查 Agent 不匹配");
  for (const agent of receipts.agents) {
    const matches =
      original.stageAgents?.filter(
        (saved) => saved.stage === agent.stage && saved.round === agent.round,
      ) ?? [];
    if (matches.length !== 1 || matches[0]?.agentId !== agent.agentId)
      blocked(`原 ${agent.stage} Agent 来源缺失或不匹配`);
  }
  if (!isDeepStrictEqual(original.stageAgents ?? [], receipts.agents))
    blocked("阶段 Agent 引用冲突");
  return receipts;
}

export class ArgosAgentResume {
  private constructor(
    readonly execution: AlertTroubleshooterRecordExecutionInput,
    readonly paths: ArgosAgentArtifactPaths,
    private readonly receipts: Receipts,
    private readonly file: string,
  ) {}

  static async open(
    execution: AlertTroubleshooterRecordExecutionInput,
    resultId: string,
  ): Promise<ArgosAgentResume> {
    const original = execution.item.originalResources;
    const resuming = Boolean(
      original?.resultDirectory || execution.item.agentId || execution.item.attempts > 1,
    );
    const attempt = resuming ? original?.originalArtifactAttempt : execution.item.attempts;
    if (!attempt) blocked("originalArtifactAttempt");
    const paths = argosAgentArtifactPaths({
      workspaceCwd: execution.workspace.cwd,
      resultId,
      queueItemId: execution.item.id,
      attempt,
    });
    const resources: AlertTaskOriginalResources = {
      attributionRecordRoot:
        original?.attributionRecordRoot ??
        originalTaskResources(execution.config.attributionRecordRoot).attributionRecordRoot,
      workspaceId: execution.workspace.workspaceId,
      workspaceCwd: execution.workspace.cwd,
      resultDirectory: paths.runDirectory,
      workItemsFile: paths.workItems,
      originalArtifactAttempt: attempt,
      recordWorkflowRefs: execution.closeContext,
    };
    if (resuming) assertOriginalArtifactLocations({ original, paths, execution });
    const file = path.join(paths.runDirectory, "pipeline-receipts.json");
    let receipts: Receipts;
    if (resuming) {
      receipts = await readOriginalReceipts({ execution, resultId, resources, file });
    } else {
      receipts = {
        version: 1,
        taskId: execution.item.id,
        resultId,
        resources,
        agents: [],
        round: 1,
        operations: {},
      };
      await execution.acceptOriginalResources?.(resources);
      execution.item.originalResources = { ...resources, ...original };
      await writeArgosJsonAtomic(file, receipts);
    }
    return new ArgosAgentResume(execution, paths, receipts, file);
  }

  get round(): number {
    return this.receipts.round;
  }

  async originalSopTarget(): Promise<string> {
    const [item] = WorkItemReferenceSchema.parse(
      JSON.parse(await readFile(this.paths.workItem, "utf8")),
    );
    const refs = this.receipts.resources.recordWorkflowRefs;
    if (
      !item ||
      item.record_id !== this.execution.item.recordId ||
      item.result_id !== this.receipts.resultId ||
      item.base_token !== refs?.baseToken ||
      item.table_id !== refs.tableId ||
      item.parent_wiki_token !== refs.parentWikiToken ||
      item.target_space_id !== refs.targetSpaceId
    )
      blocked("原单条输入与任务/认领不匹配");
    return item.troubleshooting_sop_doc;
  }

  async nextRound(): Promise<void> {
    this.receipts.round += 1;
    await writeArgosJsonAtomic(this.file, this.receipts);
  }

  async run<T>(
    operation: string,
    files: string[],
    execute: () => Promise<T>,
    read: () => Promise<T>,
  ): Promise<T> {
    const receipt = this.receipts.operations[operation];
    if (receipt?.complete) {
      let current: Record<string, string>;
      try {
        current = await hashes(files);
      } catch {
        blocked(`已完成 ${operation} 的产物缺失`);
      }
      if (JSON.stringify(current) !== JSON.stringify(receipt.hashes))
        blocked(`已完成 ${operation} 的产物已变化`);
      return read();
    }
    if (receipt && files.length > 0) {
      let existing: Record<string, string> | null = null;
      try {
        existing = await hashes(files);
      } catch (error) {
        if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT"))
          throw error;
      }
      if (existing && JSON.stringify(existing) !== JSON.stringify(receipt.hashes)) {
        const result = await read();
        this.receipts.operations[operation] = { complete: true, hashes: existing };
        await writeArgosJsonAtomic(this.file, this.receipts);
        return result;
      }
    }
    if (!receipt) {
      let before: Record<string, string> = {};
      try {
        before = await hashes(files);
      } catch (error) {
        if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT"))
          throw error;
      }
      this.receipts.operations[operation] = { complete: false, hashes: before };
      await writeArgosJsonAtomic(this.file, this.receipts);
    }
    const result = await execute();
    this.receipts.operations[operation] = { complete: true, hashes: await hashes(files) };
    await writeArgosJsonAtomic(this.file, this.receipts);
    return result;
  }

  async agent(
    stage: AlertTroubleshooterAgentStageInput,
    round: number,
  ): Promise<{ agentId: string; lastMessage: string | null }> {
    const name = stage.stage;
    if (name !== "investigation" && name !== "sop_summary" && name !== "review")
      return blocked("未知阶段");
    const agents = this.execution.item.originalResources?.stageAgents ?? [];
    const original = agents.find((agent) => agent.stage === name && agent.round === round);
    const env = await this.execution.beforeBusinessWrite?.();
    if (env) this.execution.commandEnvironment = { ...this.execution.commandEnvironment, ...env };
    const managed = alertTaskAgentEnvironment(this.execution.commandEnvironment);
    if (original)
      return this.execution.continueAgent(original.agentId, {
        stage: name,
        prompt: stage.prompt,
        outputSchema: stage.outputSchema,
        env: managed,
      });
    // An operation already started but has no accepted Agent cannot be replaced on retry.
    if (
      this.execution.item.attempts !== this.receipts.resources.originalArtifactAttempt &&
      this.receipts.operations[`agent-start:${name}:${round}`]
    )
      blocked(`原 ${name} Agent 未知`);
    this.receipts.operations[`agent-start:${name}:${round}`] = { complete: false, hashes: {} };
    await writeArgosJsonAtomic(this.file, this.receipts);
    return this.execution.launchAgent({
      ...stage,
      env: managed,
      onAgentAccepted: async (agentId) => {
        const reference: Receipts["agents"][number] = { stage: name, round, agentId };
        await this.execution.acceptOriginalResources?.({ stageAgents: [reference] });
        this.execution.item.originalResources = {
          ...this.execution.item.originalResources,
          stageAgents: [...agents, reference],
        };
        this.receipts.agents.push(reference);
        await writeArgosJsonAtomic(this.file, this.receipts);
        if (name === "investigation" && round === 1) this.execution.item.agentId = agentId;
      },
    });
  }

  originalInvestigationAgent(): string {
    const id = this.execution.item.originalResources?.stageAgents?.find(
      (agent) => agent.stage === "investigation" && agent.round === 1,
    )?.agentId;
    if (!id || id !== this.execution.item.agentId) blocked("原排查 Agent 未知");
    return id;
  }
}
