import type { Command } from "commander";
import type { SingleResult } from "../../output/index.js";
import type { WorkflowRun, WorkflowScriptFile } from "@getpaseo/protocol/workflow/types";
import type { WorkflowDryRunPlan } from "./dry-run.js";
import { workflowRunSchema } from "./schema.js";
import { assertWorkflowCommandProtocol } from "./protocol.js";
import {
  connectWorkflowClient,
  resolveWorkflowCliPath,
  resolveWorkflowTargetInputMode,
  toWorkflowCommandError,
  type WorkflowCommandOptions,
} from "./shared.js";

export async function runWorkflowCommand(
  scriptPath: string,
  inputPayload: string | undefined,
  options: WorkflowCommandOptions,
  _command: Command,
): Promise<SingleResult<WorkflowRun> | SingleResult<WorkflowDryRunPlan>> {
  const client = await connectWorkflowClient(options.daemonTarget);
  try {
    assertWorkflowCommandProtocol(client.getLastServerInfoMessage());
    assertSimulationOptions(options);
    const resolvedScriptPath = resolveWorkflowCliPath(scriptPath);
    const targetInputMode = resolveWorkflowTargetInputMode(options.inputType, options.node);
    if (targetInputMode === "node_input" && options.preset) {
      throw new Error("--preset cannot be used with --input-type node-input");
    }
    let scriptFile: WorkflowScriptFile | undefined;
    if (options.dryRun) {
      if (options.background) {
        throw new Error("--background cannot be used with --dry-run");
      }
      scriptFile = await inspectWorkflowScript(client, resolvedScriptPath);
    }
    const resolvedInputPayload = await resolveWorkflowInputPayload({
      client,
      scriptPath: resolvedScriptPath,
      inputPayload,
      presetId: options.preset,
      scriptFile,
    });
    if (scriptFile) {
      const { buildWorkflowDryRunPlan, workflowDryRunSchema } = await import("./dry-run.js");
      return {
        type: "single",
        data: await buildWorkflowDryRunPlan({
          scriptFile,
          inputPayload: resolvedInputPayload,
          targetNodeId: options.node,
          targetInputMode,
          mocks: options.mocks,
        }),
        schema: workflowDryRunSchema,
      };
    }
    const payload = await client.workflowRun({
      scriptPath: resolvedScriptPath,
      inputPayload: resolvedInputPayload,
      workspaceId: options.workspace ?? process.env.PASEO_WORKSPACE_ID,
      projectId: options.project ?? process.env.PASEO_PROJECT_ID,
      ...(options.node ? { targetNodeId: options.node } : {}),
      ...(targetInputMode ? { targetInputMode } : {}),
    });
    if (payload.error || !payload.run) {
      throw new Error(payload.error ?? "Workflow run did not start");
    }
    let run = payload.run;
    while (!options.background && run.status === "running") {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
      const next = await client.workflowGetRun({ runId: run.id });
      if (next.error || !next.run) {
        throw new Error(next.error ?? `Workflow run not found: ${run.id}`);
      }
      run = next.run;
    }
    return { type: "single", data: run, schema: workflowRunSchema };
  } catch (error) {
    throw toWorkflowCommandError("WORKFLOW_RUN_FAILED", "run workflow", error);
  } finally {
    await client.close().catch(() => {});
  }
}

function assertSimulationOptions(options: WorkflowCommandOptions): void {
  if (options.mocks !== undefined && !options.dryRun) {
    throw new Error("--mocks requires --dry-run or the dry-run command");
  }
}

async function resolveWorkflowInputPayload(input: {
  client: Awaited<ReturnType<typeof connectWorkflowClient>>;
  scriptPath: string;
  inputPayload: string | undefined;
  presetId: string | undefined;
  scriptFile?: WorkflowScriptFile;
}): Promise<string> {
  if (!input.presetId) {
    if (!input.inputPayload) {
      throw new Error("Provide input JSON or select a workflow input preset with --preset");
    }
    return input.inputPayload;
  }
  const scriptFile =
    input.scriptFile ?? (await inspectWorkflowScript(input.client, input.scriptPath));
  const preset = scriptFile.script.inputPresets?.find(
    (candidate) => candidate.id === input.presetId,
  );
  if (!preset) {
    throw new Error(`Workflow input preset not found: ${input.presetId}`);
  }
  const override = input.inputPayload ? parseInputObject(input.inputPayload) : {};
  return JSON.stringify({
    ...preset.payload,
    ...override,
  });
}

async function inspectWorkflowScript(
  client: Awaited<ReturnType<typeof connectWorkflowClient>>,
  scriptPath: string,
): Promise<WorkflowScriptFile> {
  const inspected = await client.workflowInspect({ scriptPath });
  if (inspected.error || !inspected.script) {
    throw new Error(inspected.error ?? `Workflow not found: ${scriptPath}`);
  }
  return inspected.script;
}

function parseInputObject(value: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    throw new Error("Workflow input must be valid JSON", { cause: error });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Workflow input must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}
