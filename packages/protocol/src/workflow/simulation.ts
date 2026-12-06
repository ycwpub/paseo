import Ajv from "ajv";
import { z } from "zod";
import {
  WorkflowDataSchema,
  WorkflowNodeInputEnvelopeSchema,
  WorkflowNodeResultEnvelopeSchema,
  WorkflowNodeResultTransportSchema,
  type WorkflowData,
  type WorkflowNodeInputEnvelope,
  type WorkflowVariableValues,
} from "./data-contract.js";
import {
  WorkflowScriptSchema,
  type WorkflowScript,
  type WorkflowStep,
  type WorkflowTargetInputMode,
} from "./types.js";
import {
  resolveOptionalWorkflowExpression,
  resolveWorkflowExpression,
  resolveWorkflowNodeInput,
  workflowValuesEqual,
} from "./data-mapping.js";
import { WorkflowVariableState, type WorkflowLoopContext } from "./variable-state.js";
import { createWorkflowForIterationPlan } from "./for-step-plan.js";
import { resolveWorkflowForControl } from "./for-step-condition.js";
import { resolveNextWorkflowStep, validateWorkflowSequenceLinks } from "./sequence.js";

export const WorkflowSimulationMocksSchema = z.record(
  z.string(),
  z.union([WorkflowNodeResultTransportSchema, z.array(WorkflowNodeResultTransportSchema)]),
);
export type WorkflowSimulationMocks = z.infer<typeof WorkflowSimulationMocksSchema>;
export type WorkflowSimulationStatus = "completed" | "blocked" | "failed";

export interface WorkflowSimulationTrace {
  stepId: string;
  stepType: WorkflowStep["type"];
  iterationPath: number[];
  status: "simulated" | "mocked" | "blocked" | "failed";
  input: WorkflowNodeInputEnvelope | null;
  output: WorkflowData | null;
  workflowVariables: WorkflowVariableValues;
  reason: string | null;
  control?: "break" | "continue";
  decision?:
    | { kind: "switch"; value: unknown; caseIndex: number | null }
    | { kind: "for"; iterations: number; brokeEarly: boolean };
}

export interface WorkflowSimulationResult {
  mode: "simulation";
  status: WorkflowSimulationStatus;
  executesSteps: false;
  registersRun: false;
  trace: WorkflowSimulationTrace[];
  output: WorkflowData | null;
  nodeOutputs: Record<string, WorkflowData>;
  workflowVariables: WorkflowVariableValues;
  error: string | null;
  limitations: string[];
}

export interface WorkflowSimulationInput {
  script: WorkflowScript;
  inputPayload: string;
  targetNodeId?: string;
  targetInputMode?: WorkflowTargetInputMode;
  mocks?: WorkflowSimulationMocks;
  maxSteps?: number;
  maxIterations?: number;
  // Optional host path arithmetic only. Never reads or creates files.
  normalizeData?: (data: WorkflowData, previousFilePath: string | undefined) => WorkflowData;
}

interface State {
  data: WorkflowData;
  nodeOutputs: Record<string, WorkflowData>;
  loop: WorkflowLoopContext | null;
  iterationPath: number[];
  filePath: string | undefined;
}

class SimulationBlocked extends Error {}

// oxlint-disable-next-line complexity -- One invocation owns input validation, bounded interpreter state and a single structured outcome.
export async function simulateWorkflow(
  input: WorkflowSimulationInput,
): Promise<WorkflowSimulationResult> {
  const trace: WorkflowSimulationTrace[] = [];
  const limitations = [
    "Commands, Python and Agents are never executed. External outputs and variable modifications come only from explicit mocks.",
    "This is not a real run: no files, artifacts, persistent runs or runtime resources are created or checked.",
    "Retries, timeouts, Agent lifecycle, provider availability, authorization and external side effects are not simulated.",
    "Parallel loops are blocked because scheduling and shared-variable races cannot be predicted.",
    "Simulation has a hard step and iteration budget. Completed means only that the simulated path completed, not that a real run will succeed.",
  ];
  let variables: WorkflowVariableState | undefined;
  let state: State = {
    data: {},
    nodeOutputs: {},
    loop: null,
    iterationPath: [],
    filePath: undefined,
  };
  let origin: WorkflowData = {};
  let direct: WorkflowNodeInputEnvelope | null = null;
  let targetId: string | undefined;
  let iterationVisits = 0;
  const mockVisits = new Map<string, number>();
  const maxSteps = budget(input.maxSteps);
  const maxIterations = budget(input.maxIterations);
  const AjvConstructor = Ajv as unknown as {
    new (options: { allErrors: boolean; strict: boolean }): {
      compile: (
        schema: Record<string, unknown>,
      ) => ((data: WorkflowData) => boolean) & { errors?: unknown };
      errorsText: (errors: unknown) => string;
    };
  };
  const ajv = new AjvConstructor({ allErrors: true, strict: false });
  const validators = new WeakMap<Record<string, unknown>, ReturnType<typeof ajv.compile>>();

  function validatorFor(schema: Record<string, unknown>) {
    let validator = validators.get(schema);
    if (!validator) {
      validator = ajv.compile({ ...schema, additionalProperties: false });
      validators.set(schema, validator);
    }
    return validator;
  }

  function validate(
    schema: Record<string, unknown> | undefined,
    data: WorkflowData,
    label: string,
  ) {
    if (!schema) return;
    const validator = validatorFor(schema);
    if (!validator(data))
      throw new Error(`${label} failed schema validation: ${ajv.errorsText(validator.errors)}`);
  }

  function normalize(data: WorkflowData, previousFilePath: string | undefined) {
    if (input.normalizeData) return input.normalizeData(structuredClone(data), previousFilePath);
    if (
      typeof data.filePath === "string" &&
      data.filePath.trim() &&
      !/^\/|^[A-Za-z]:[\\/]|^\\\\/.test(data.filePath)
    ) {
      throw new SimulationBlocked("Cannot resolve relative filePath without host path context");
    }
    return structuredClone(data);
  }

  function context(stepId: string, current: State) {
    const supplied = stepId === targetId ? direct : null;
    return {
      workflowInputs: origin,
      currentInput: current.data,
      nodeOutputs: current.nodeOutputs,
      workflowVariables: supplied?.workflow.var ?? variables!.snapshotWorkflow(),
      nodeVariables: supplied?.node.var ?? variables!.snapshotNode(stepId),
      loopVariables: supplied?.loop ?? variables!.snapshotLoop(current.loop),
    };
  }

  async function sequence(
    steps: WorkflowStep[],
    current: State,
    afterStep?: (state: State, entry: WorkflowSimulationTrace) => boolean,
  ): Promise<State> {
    const error = validateWorkflowSequenceLinks(steps);
    if (error) throw new Error(error);
    let index: number | null = steps.length ? 0 : null;
    while (index !== null) {
      current = await visit(steps[index], current);
      if (afterStep?.(current, trace[trace.length - 1])) break;
      index = resolveNextWorkflowStep(steps, index)?.index ?? null;
    }
    return current;
  }

  // oxlint-disable-next-line complexity -- The bounded step dispatcher keeps control-flow, mock application and trace failure propagation together.
  async function visit(step: WorkflowStep, current: State): Promise<State> {
    if (trace.length >= maxSteps)
      throw new SimulationBlocked(`Simulation step budget exhausted (${maxSteps})`);
    const entry: WorkflowSimulationTrace = {
      stepId: step.id,
      stepType: step.type,
      iterationPath: [...current.iterationPath],
      status: "simulated",
      input: null,
      output: null,
      workflowVariables: variables!.snapshotWorkflow(),
      reason: null,
    };
    trace.push(entry);
    try {
      const supplied = step.id === targetId ? direct : null;
      const mapping =
        step.type === "bash" || step.type === "python" || step.type === "agent"
          ? step.inputs
          : undefined;
      const data = supplied?.data ?? resolveWorkflowNodeInput(mapping, context(step.id, current));
      validate(step.inputSchema, data, `Workflow node ${step.id} input`);
      current = { ...current, data: normalize(data, current.filePath) };
      if (typeof current.data.filePath === "string" && current.data.filePath.trim())
        current.filePath = current.data.filePath;
      entry.input = supplied
        ? structuredClone(supplied)
        : variables!.createNodeInput(step.id, current.data, origin, current.loop);
      // Preserve the last known state when a descendant blocks.
      state = current;
      if (step.type === "switch") {
        const value = resolveOptionalWorkflowExpression(
          step.switchVar ?? "{{data.control}}",
          context(step.id, current),
        );
        const index = step.cases.findIndex((candidate) =>
          workflowValuesEqual(candidate.equals, value, step.caseSensitive ?? false),
        );
        entry.decision = {
          kind: "switch",
          value: value ?? null,
          caseIndex: index < 0 ? null : index,
        };
        current = await sequence(
          index < 0 ? (step.defaultSteps ?? []) : step.cases[index].steps,
          current,
        );
      } else if (step.type === "for") {
        if ((step.executionMode ?? "serial") === "parallel")
          throw new SimulationBlocked("Parallel For scheduling is not simulated");
        if ((step.concurrency ?? 1) !== 1)
          throw new Error(`For step ${step.id} in serial mode requires concurrency 1`);
        const plan = createWorkflowForIterationPlan({
          step,
          resolveExpression: (expression) =>
            resolveWorkflowExpression(expression, context(step.id, current)),
        });
        const scope = variables!.createLoopScope(step.loopVariables);
        const initial = current;
        let iterations = 0;
        let brokeEarly = false;
        for (let index = 0; plan.iterationCount === null || index < plan.iterationCount; index++) {
          if (++iterationVisits > maxIterations)
            throw new SimulationBlocked(`Simulation iteration budget exhausted (${maxIterations})`);
          const signal: { control: "" | "break" | "continue" } = { control: "" };
          const iteration: State = {
            ...initial,
            data: structuredClone(initial.data),
            nodeOutputs: structuredClone(initial.nodeOutputs),
            loop: {
              scope,
              item: plan.itemAt(index),
              index,
              count: plan.count,
              modificationAllowed: true,
            },
            iterationPath: [...initial.iterationPath, index],
          };
          current = await sequence(step.steps, iteration, (next, childEntry) => {
            signal.control = resolveWorkflowForControl({
              step,
              resolveOptional: (expression) =>
                resolveOptionalWorkflowExpression(expression, context(step.id, next)),
            });
            if (signal.control) childEntry.control = signal.control;
            return Boolean(signal.control);
          });
          iterations++;
          if (signal.control === "break") {
            brokeEarly = true;
            break;
          }
        }
        current = { ...current, loop: initial.loop, iterationPath: initial.iterationPath };
        entry.decision = { kind: "for", iterations, brokeEarly };
      } else {
        const configured = mocks[step.id];
        const occurrence = mockVisits.get(step.id) ?? 0;
        mockVisits.set(step.id, occurrence + 1);
        const mock = Array.isArray(configured) ? configured[occurrence] : configured;
        if (!mock)
          throw new SimulationBlocked(
            `External node ${step.id} requires an explicit mock result (visit ${occurrence + 1})`,
          );
        const envelope = WorkflowNodeResultEnvelopeSchema.parse(structuredClone(mock));
        if (envelope.base_resp.status_code !== 0)
          throw new Error(
            `Mock ${step.id} failed: ${envelope.base_resp.status_msg || envelope.base_resp.status_code}`,
          );
        validate(step.outputSchema, envelope.data, `Workflow node ${step.id} output`);
        const output = normalize(envelope.data, current.filePath);
        await variables!.apply(envelope.modify, current.loop);
        current = { ...current, data: output };
        if (typeof output.filePath === "string" && output.filePath.trim())
          current.filePath = output.filePath;
        entry.status = "mocked";
      }
      current = {
        ...current,
        nodeOutputs: { ...current.nodeOutputs, [step.id]: structuredClone(current.data) },
      };
      entry.output = structuredClone(current.data);
      entry.workflowVariables = variables!.snapshotWorkflow();
      state = current;
      return current;
    } catch (error) {
      entry.status = error instanceof SimulationBlocked ? "blocked" : "failed";
      entry.reason = error instanceof Error ? error.message : String(error);
      entry.workflowVariables = variables!.snapshotWorkflow();
      throw error;
    }
  }

  let mocks: WorkflowSimulationMocks = {};
  try {
    const script = WorkflowScriptSchema.parse(input.script);
    variables = new WorkflowVariableState(script.variables, script.steps);
    const allSteps = collectSteps(script.steps);
    const ids = new Set<string>();
    for (const step of allSteps) {
      if (ids.has(step.id)) throw new Error(`Duplicate workflow node ID: ${step.id}`);
      ids.add(step.id);
      if (step.inputSchema) validatorFor(step.inputSchema);
      if (
        (step.type === "bash" || step.type === "python" || step.type === "agent") &&
        step.outputSchema
      )
        validatorFor(step.outputSchema);
    }
    if (script.outputSchema) validatorFor(script.outputSchema);
    mocks = WorkflowSimulationMocksSchema.parse(input.mocks ?? {});
    for (const id of Object.keys(mocks)) {
      const step = allSteps.find((candidate) => candidate.id === id);
      if (!step || step.type === "for" || step.type === "switch")
        throw new Error(`Invalid external mock node: ${id}`);
    }
    targetId = input.targetNodeId?.trim() || undefined;
    const target = targetId ? allSteps.find((step) => step.id === targetId) : undefined;
    if (targetId && !target) throw new Error(`Workflow node not found: ${targetId}`);
    const raw: unknown = JSON.parse(input.inputPayload);
    if (input.targetInputMode === "node_input") {
      if (!target) throw new Error("Direct node input requires a target workflow node");
      direct = WorkflowNodeInputEnvelopeSchema.parse(raw);
      direct.data = normalize(direct.data, undefined);
      origin = structuredClone(direct.origin_input);
      state.data = direct.data;
      validate(target.inputSchema, state.data, "Workflow node input");
    } else {
      state.data = normalize(WorkflowDataSchema.parse(raw), undefined);
      origin = structuredClone(state.data);
      validate(script.steps[0].inputSchema, state.data, "Workflow input");
    }
    state.filePath = typeof state.data.filePath === "string" ? state.data.filePath : "";
    state = target ? await visit(target, state) : await sequence(script.steps, state);
    validate(script.outputSchema, state.data, "Workflow output");
    return result("completed", null);
  } catch (error) {
    return result(
      error instanceof SimulationBlocked ? "blocked" : "failed",
      error instanceof Error ? error.message : String(error),
    );
  }

  function result(
    status: WorkflowSimulationStatus,
    error: string | null,
  ): WorkflowSimulationResult {
    return {
      mode: "simulation",
      status,
      executesSteps: false,
      registersRun: false,
      trace,
      output: status === "completed" ? structuredClone(state.data) : null,
      nodeOutputs: structuredClone(state.nodeOutputs),
      workflowVariables: variables?.snapshotWorkflow() ?? {},
      error,
      limitations,
    };
  }
}

function budget(value: number | undefined): number {
  return Number.isSafeInteger(value) && value! > 0 ? Math.min(value!, 1000) : 1000;
}

function collectSteps(steps: WorkflowStep[]): WorkflowStep[] {
  const error = validateWorkflowSequenceLinks(steps);
  if (error) throw new Error(error);
  return steps.flatMap((step) => {
    if (step.type === "for") return [step, ...collectSteps(step.steps)];
    if (step.type === "switch") {
      return [
        step,
        ...step.cases.flatMap((candidate) => collectSteps(candidate.steps)),
        ...collectSteps(step.defaultSteps ?? []),
      ];
    }
    return [step];
  });
}
