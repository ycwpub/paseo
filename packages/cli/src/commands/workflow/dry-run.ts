import { dirname, isAbsolute, resolve } from "node:path";
import { Ajv } from "ajv";
import {
  WorkflowDataSchema,
  WorkflowNodeInputEnvelopeSchema,
  type WorkflowData,
  type WorkflowNodeInputEnvelope,
} from "@getpaseo/protocol/workflow/data-contract";
import type {
  WorkflowScriptFile,
  WorkflowStep,
  WorkflowTargetInputMode,
} from "@getpaseo/protocol/workflow/types";
import type { OutputSchema } from "../../output/index.js";
import {
  simulateWorkflow,
  WorkflowSimulationMocksSchema,
  type WorkflowSimulationResult,
} from "@getpaseo/protocol/workflow/simulation";
import { buildWorkflowPlan, type WorkflowPlan } from "./plan-model.js";
import { workflowPlanSchema } from "./schema.js";

export interface WorkflowDryRunPlan extends WorkflowPlan {
  dryRun: true;
  mode: "simulation";
  executesSteps: false;
  registersRun: false;
  inputPayload: string;
  targetNodeId: string | null;
  targetInputMode: WorkflowTargetInputMode;
  inputValidationNodeId: string | null;
  limitations: string[];
  simulation: WorkflowSimulationResult;
}

interface WorkflowDryRunInput {
  scriptFile: WorkflowScriptFile;
  inputPayload: string;
  targetNodeId?: string;
  targetInputMode?: WorkflowTargetInputMode;
  mocks?: string;
}

export async function buildWorkflowDryRunPlan(
  input: WorkflowDryRunInput,
): Promise<WorkflowDryRunPlan> {
  const plan = buildWorkflowPlan(input.scriptFile);
  const targetNodeId = input.targetNodeId?.trim() || null;
  const targetInputMode = input.targetInputMode ?? "upstream_output";
  const targetStep = targetNodeId ? findStep(input.scriptFile.script.steps, targetNodeId) : null;
  if (targetNodeId && !targetStep) {
    throw new Error(`Workflow node not found: ${targetNodeId}`);
  }
  const direct = targetInputMode === "node_input";
  if (direct && !targetStep) {
    throw new Error("Direct node input requires a target workflow node");
  }
  const parsed: unknown = JSON.parse(input.inputPayload);
  let payload: WorkflowData | WorkflowNodeInputEnvelope;
  let data: WorkflowData;
  if (direct) {
    const envelope = WorkflowNodeInputEnvelopeSchema.parse(parsed);
    payload = envelope;
    data = envelope.data;
  } else {
    payload = WorkflowDataSchema.parse(parsed);
    data = payload;
  }
  Object.assign(data, normalizeSimulationData(data, input.scriptFile.path));
  const schemaStep = direct ? targetStep : input.scriptFile.script.steps[0];
  if (schemaStep?.inputSchema) {
    const ajv = new Ajv({ allErrors: true, strict: false });
    const validate = ajv.compile({ ...schemaStep.inputSchema, additionalProperties: false });
    if (!validate(data)) {
      throw new Error(
        `Workflow input failed schema validation: ${ajv.errorsText(validate.errors)}`,
      );
    }
  }
  const simulation = await simulateWorkflow({
    script: input.scriptFile.script,
    inputPayload: JSON.stringify(payload),
    targetNodeId: targetNodeId ?? undefined,
    targetInputMode,
    mocks: WorkflowSimulationMocksSchema.parse(input.mocks ? JSON.parse(input.mocks) : {}),
    normalizeData: (nodeData, previousFilePath) =>
      normalizeSimulationData(nodeData, previousFilePath ?? input.scriptFile.path),
  });
  return {
    ...plan,
    dryRun: true,
    mode: "simulation",
    executesSteps: false,
    registersRun: false,
    inputPayload: JSON.stringify(payload),
    targetNodeId,
    targetInputMode,
    inputValidationNodeId: schemaStep?.id ?? null,
    simulation,
    limitations: [
      ...simulation.limitations,
      "The nodes graph includes all branches; only simulation.trace describes the selected path.",
      "Side effects are author-declared metadata, not a complete analysis of commands or Agent behavior.",
      "Provider availability, workspace/project authorization and runtime resources are not checked.",
    ],
  };
}

function normalizeSimulationData(data: WorkflowData, previousFilePath: string): WorkflowData {
  const filePath = data.filePath;
  return typeof filePath === "string" && filePath.trim() && !isAbsolute(filePath)
    ? { ...data, filePath: resolve(dirname(previousFilePath), filePath) }
    : data;
}

export const workflowDryRunSchema: OutputSchema<WorkflowDryRunPlan> = {
  idField: "path",
  columns: workflowPlanSchema.columns,
  renderHuman: (result) => {
    const plan = result.type === "single" ? result.data : result.data[0];
    if (!plan) return "";
    return [
      `Simulation dry-run: ${plan.name} (${plan.simulation.status})`,
      "No workflow steps executed; no run registered.",
      `Path: ${plan.path}`,
      `Target: ${plan.targetNodeId ?? "entire workflow"} (${plan.targetInputMode})`,
      `Input schema node: ${plan.inputValidationNodeId ?? "none"}`,
      `Input JSON: ${plan.inputPayload}`,
      `Declared side effects: ${plan.sideEffects.join(", ") || "none declared"}`,
      `Write back: ${plan.requiresWriteBack ? "required" : "not declared"}`,
      ...plan.simulation.trace.map((entry) =>
        [
          `Trace ${entry.stepId} [${entry.iterationPath.join(".")}] (${entry.stepType}): ${entry.status}`,
          `  Input: ${JSON.stringify(entry.input)}`,
          `  Output: ${JSON.stringify(entry.output)}`,
          `  Variables: ${JSON.stringify(entry.workflowVariables)}`,
          ...(entry.decision ? [`  Decision: ${JSON.stringify(entry.decision)}`] : []),
          ...(entry.control ? [`  Control: ${entry.control}`] : []),
          ...(entry.reason ? [`  Reason: ${entry.reason}`] : []),
        ].join("\n"),
      ),
      `Simulated output: ${JSON.stringify(plan.simulation.output)}`,
      ...(plan.simulation.error ? [`Simulation stopped: ${plan.simulation.error}`] : []),
      ...plan.nodes.map((node) =>
        [
          `Node ${node.path} (${node.type}) -> ${node.nextNodeIds.join(", ") || "end"}`,
          `  Declared side effects: ${node.sideEffects.join(", ") || "none declared"}; write back: ${node.requiresWriteBack}`,
          `  Idempotency key: ${node.idempotencyKey ?? "not declared"}`,
          `  Rollback hint: ${node.rollbackHint ?? "not declared"}`,
        ].join("\n"),
      ),
      ...plan.limitations.map((limitation) => `Limitation: ${limitation}`),
    ].join("\n");
  },
};

function findStep(steps: WorkflowStep[], id: string): WorkflowStep | null {
  for (const step of steps) {
    if (step.id === id) return step;
    let children: WorkflowStep[] = [];
    if (step.type === "for") children = step.steps;
    if (step.type === "switch") {
      children = [
        ...step.cases.flatMap((candidate) => candidate.steps),
        ...(step.defaultSteps ?? []),
      ];
    }
    const nested = findStep(children, id);
    if (nested) return nested;
  }
  return null;
}
