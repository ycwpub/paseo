import type { ScriptCliToolDefinition } from "@getpaseo/protocol/tools/custom-script-tools";

export const SCRIPT_TOOL_TEMPLATES = {
  bash: 'set -euo pipefail\n# Read one JSON object from stdin and echo it as the JSON result.\ninput="$(cat)"\nprintf \'%s\\n\' "$input"\n',
  python:
    "import json\nimport sys\n\n# Read one JSON object from stdin and write one JSON result.\ninputs = json.load(sys.stdin)\nprint(json.dumps(inputs))\n",
};

export interface ScriptToolResult {
  output?: unknown;
  stdout: string;
  stderr: string;
  exitCode: number;
  error: string | null;
}

export interface ScriptToolGateway {
  inspectCliTool(id: string): Promise<{
    tool: ScriptCliToolDefinition | null;
    version: string | null;
    error: string | null;
  }>;
  saveCliTool(
    tool: ScriptCliToolDefinition,
    expectedVersion: string | null,
  ): Promise<{
    tool: ScriptCliToolDefinition | null;
    version: string | null;
    error: string | null;
  }>;
  deleteCliTool(id: string, expectedVersion: string): Promise<{ id: string; error: string | null }>;
  runCliTool(id: string, input: Record<string, unknown>): Promise<ScriptToolResult>;
}

export interface ScriptToolFields {
  id: string;
  name: string;
  description: string;
  type: "bash" | "python";
  code: string;
  inputSchema: string;
  outputSchema: string;
  timeoutMs: string;
}

export interface ScriptToolRuntime {
  gateway: ScriptToolGateway | null;
  connected: boolean;
  supported: boolean;
}

export interface ScriptToolFormSnapshot extends ScriptToolRuntime {
  serverId: string;
  id?: string;
}

type ValidationError =
  | "required"
  | "invalidId"
  | "invalidJson"
  | "schemaObject"
  | "inputObject"
  | "invalidTimeout";

export interface ScriptToolFormState {
  serverId: string;
  fields: ScriptToolFields;
  resolution: "idle" | "pending" | "complete" | "error";
  version: string | null;
  idLocked: boolean;
  connected: boolean;
  supported: boolean;
  busy: "save" | "delete" | "run" | null;
  errors: Partial<Record<keyof ScriptToolFields, ValidationError>>;
  testInput: string;
  testInputError: "invalidJson" | "schemaObject" | null;
  result: ScriptToolResult | null;
  error: string | null;
  saved: boolean;
  codeRevision: number;
  dirty: boolean;
  canSave: boolean;
  canRun: boolean;
  canDelete: boolean;
}

function fieldsFromTool(tool: ScriptCliToolDefinition): ScriptToolFields {
  return {
    id: tool.id,
    name: tool.name ?? "",
    description: tool.description,
    type: tool.type,
    code: tool.code,
    inputSchema: JSON.stringify(tool.inputSchema, null, 2),
    outputSchema: JSON.stringify(tool.outputSchema, null, 2),
    timeoutMs: tool.timeoutMs === undefined ? "" : String(tool.timeoutMs),
  };
}

function parseObject(value: string): {
  value: Record<string, unknown> | null;
  error: "invalidJson" | "schemaObject" | null;
} {
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { value: null, error: "schemaObject" };
    }
    return { value: parsed as Record<string, unknown>, error: null };
  } catch {
    return { value: null, error: "invalidJson" };
  }
}

function validate(fields: ScriptToolFields) {
  const errors: ScriptToolFormState["errors"] = {};
  if (!/^[a-z][a-z0-9_-]*$/.test(fields.id)) errors.id = "invalidId";
  if (!fields.description.trim()) errors.description = "required";
  if (!fields.code.trim()) errors.code = "required";
  const input = parseObject(fields.inputSchema);
  const output = parseObject(fields.outputSchema);
  if (input.error) errors.inputSchema = input.error;
  else if (input.value?.type !== "object") errors.inputSchema = "inputObject";
  if (output.error) errors.outputSchema = output.error;
  if (
    fields.timeoutMs &&
    (!/^\d+$/.test(fields.timeoutMs) ||
      Number(fields.timeoutMs) < 1000 ||
      Number(fields.timeoutMs) > 600_000)
  ) {
    errors.timeoutMs = "invalidTimeout";
  }
  const tool: ScriptCliToolDefinition | null = Object.keys(errors).length
    ? null
    : {
        id: fields.id,
        ...(fields.name.trim() ? { name: fields.name.trim() } : {}),
        description: fields.description,
        type: fields.type,
        code: fields.code,
        inputSchema: input.value!,
        outputSchema: output.value!,
        ...(fields.timeoutMs ? { timeoutMs: Number(fields.timeoutMs) } : {}),
      };
  return { errors, tool };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function openScriptToolForm(snapshot: ScriptToolFormSnapshot) {
  let runtime: ScriptToolRuntime = snapshot;
  let closed = false;
  let savedId: string | null = snapshot.id ?? null;
  let savedFields: string | null = null;
  const listeners = new Set<() => void>();
  let state: ScriptToolFormState = {
    serverId: snapshot.serverId,
    fields: {
      id: snapshot.id ?? "",
      name: "",
      description: "",
      type: "bash",
      code: SCRIPT_TOOL_TEMPLATES.bash,
      inputSchema: '{\n  "type": "object",\n  "properties": {}\n}',
      outputSchema: "{}",
      timeoutMs: "",
    },
    resolution: snapshot.id ? "idle" : "complete",
    version: null,
    idLocked: Boolean(snapshot.id),
    connected: snapshot.connected,
    supported: snapshot.supported,
    busy: null,
    errors: {},
    testInput: "{}",
    testInputError: null,
    result: null,
    error: null,
    saved: false,
    codeRevision: 0,
    dirty: false,
    canSave: false,
    canRun: false,
    canDelete: false,
  };

  function derive() {
    const { errors } = validate(state.fields);
    const testInputError = parseObject(state.testInput).error;
    const available =
      !closed &&
      runtime.connected &&
      runtime.supported &&
      Boolean(runtime.gateway) &&
      state.resolution === "complete" &&
      !state.busy;
    state = {
      ...state,
      idLocked: savedId !== null || state.busy === "save",
      errors,
      testInputError,
      connected: runtime.connected,
      supported: runtime.supported,
      dirty: savedFields !== JSON.stringify(state.fields),
      canSave: available && Object.keys(errors).length === 0,
      canRun: available && state.version !== null && testInputError === null,
      canDelete: available && state.version !== null,
    };
  }

  function publish(patch: Partial<ScriptToolFormState> = {}) {
    if (closed) return;
    state = { ...state, ...patch };
    derive();
    for (const listener of listeners) listener();
  }
  derive();

  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close: () => {
      closed = true;
      listeners.clear();
    },
    applyRuntime: (next: ScriptToolRuntime) => {
      runtime = next;
      publish();
    },
    setField: <K extends keyof ScriptToolFields>(key: K, value: ScriptToolFields[K]) => {
      if ((key === "id" && state.idLocked) || state.resolution !== "complete") return;
      publish({ fields: { ...state.fields, [key]: value }, saved: false });
    },
    useTemplate: () => {
      if (state.resolution !== "complete") return;
      publish({
        fields: { ...state.fields, code: SCRIPT_TOOL_TEMPLATES[state.fields.type] },
        codeRevision: state.codeRevision + 1,
        saved: false,
      });
    },
    reportError: (error: unknown) => {
      publish({ error: errorMessage(error) });
    },
    setTestInput: (value: string) => {
      publish({ testInput: value });
    },
    load: async () => {
      if (
        closed ||
        !snapshot.id ||
        state.resolution === "complete" ||
        state.resolution === "pending" ||
        !runtime.connected ||
        !runtime.supported ||
        !runtime.gateway
      )
        return;
      publish({ resolution: "pending", error: null });
      try {
        const payload = await runtime.gateway.inspectCliTool(snapshot.id);
        if (closed) return;
        if (payload.error) throw new Error(payload.error);
        if (!payload.tool || !payload.version) throw new Error("Tool no longer exists");
        savedFields = JSON.stringify(fieldsFromTool(payload.tool));
        publish({
          fields: fieldsFromTool(payload.tool),
          version: payload.version,
          resolution: "complete",
        });
      } catch (error) {
        publish({ resolution: "error", error: errorMessage(error) });
      }
    },
    save: async () => {
      if (!state.canSave || !runtime.gateway) return false;
      const tool = validate(state.fields).tool!;
      const submittedFields = JSON.stringify(state.fields);
      const expectedVersion = state.version;
      publish({ busy: "save", error: null, saved: false });
      try {
        const payload = await runtime.gateway.saveCliTool(tool, expectedVersion);
        if (payload.error) throw new Error(payload.error);
        if (!payload.tool || !payload.version)
          throw new Error("Host did not return the saved tool");
        // Preserve the mutation outcome for Host catalog invalidation after leaving.
        if (closed) return true;
        savedId = payload.tool.id;
        savedFields = submittedFields;
        publish({ version: payload.version, idLocked: true, saved: true });
        return true;
      } catch (error) {
        publish({ error: errorMessage(error) });
        return false;
      } finally {
        publish({ busy: null });
      }
    },
    delete: async () => {
      if (!state.canDelete || !runtime.gateway || !savedId || !state.version) return false;
      publish({ busy: "delete", error: null });
      try {
        const payload = await runtime.gateway.deleteCliTool(savedId, state.version!);
        if (payload.error) throw new Error(payload.error);
        if (closed) return true;
        publish({ version: null, result: null });
        return true;
      } catch (error) {
        publish({ error: errorMessage(error) });
        return false;
      } finally {
        publish({ busy: null });
      }
    },
    run: async () => {
      if (!state.canRun || !runtime.gateway || !savedId) return;
      const input = parseObject(state.testInput).value!;
      publish({ busy: "run", result: null, error: null });
      try {
        const result = await runtime.gateway.runCliTool(savedId, input);
        publish({ result });
      } catch (error) {
        publish({ error: errorMessage(error) });
      } finally {
        publish({ busy: null });
      }
    },
  };
}

export type ScriptToolFormModel = ReturnType<typeof openScriptToolForm>;
