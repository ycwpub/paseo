import { Command } from "commander";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkflowScriptFileSchema } from "@getpaseo/protocol/workflow/types";
import { createWorkflowCommand } from "./index.js";
import { runWorkflowCommand } from "./run.js";
import { WORKFLOW_PROTOCOL_REVISION, WORKFLOW_PROTOCOL_VERSION } from "./protocol.js";
import { createOutputOptions, renderAsync, renderJson } from "../../output/index.js";
import { buildWorkflowDryRunPlan } from "./dry-run.js";

const client = vi.hoisted(() => ({
  getLastServerInfoMessage: vi.fn(),
  workflowInspect: vi.fn(),
  workflowRun: vi.fn(),
  workflowGetRun: vi.fn(),
  close: vi.fn().mockResolvedValue(undefined),
}));

// Unit tests intercept the transport to detect execution requests; CLI acceptance uses a real daemon.
vi.mock("./shared.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./shared.js")>()),
  connectWorkflowClient: vi.fn().mockResolvedValue(client),
}));

const scriptFile = WorkflowScriptFileSchema.parse({
  path: "/tmp/dry-preview.json",
  script: {
    apiVersion: "paseo.sh/workflow/v1",
    kind: "Workflow",
    version: 1,
    name: "Dry preview",
    inputPresets: [{ id: "smoke", name: "Smoke", payload: { count: 1 } }],
    steps: [
      {
        id: "write",
        type: "bash",
        initialCommand: "touch /tmp/must-not-execute",
        inputSchema: {
          type: "object",
          required: ["count"],
          properties: { count: { type: "integer" } },
        },
        sideEffects: ["local_file_write"],
        requiresWriteBack: true,
        rollbackHint: "Remove the marker",
      },
    ],
  },
});

function preview(input: string | undefined, options = {}) {
  return runWorkflowCommand(
    scriptFile.path,
    input,
    {
      daemonTarget: { kind: "endpoint", host: "127.0.0.1:1" },
      dryRun: true,
      ...options,
    },
    new Command(),
  );
}

describe("workflow run dry-run", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.getLastServerInfoMessage.mockReturnValue({
      features: {
        workflowCommandResultFd3: true,
        workflowProtocolVersion: WORKFLOW_PROTOCOL_VERSION,
        workflowProtocolRevision: WORKFLOW_PROTOCOL_REVISION,
      },
    });
    client.workflowInspect.mockResolvedValue({ script: scriptFile });
    client.workflowRun.mockRejectedValue(new Error("Workflow execution must not be requested"));
  });

  it("documents static preview without workflow step execution", () => {
    const run = createWorkflowCommand().commands.find((command) => command.name() === "run");
    const help = run?.helpInformation() ?? "";

    expect(help).toContain("--dry-run");
    expect(help).toContain("without executing steps or registering a run");
  });

  it("exposes the standalone dry-run command with launch input options", () => {
    const command = createWorkflowCommand().commands.find(
      (candidate) => candidate.name() === "dry-run",
    );
    expect(command?.description()).toContain("without executing steps or registering a run");
    expect(command?.helpInformation()).toContain("[input-json]");
    expect(command?.helpInformation()).toContain("--preset");
    expect(command?.helpInformation()).toContain("--node");
    expect(command?.helpInformation()).toContain("--input-type");
  });

  it("simulates until an unmocked external node blocks and never calls execution or polling", async () => {
    const result = await preview('{"count":2}');

    expect(result.data).toMatchObject({
      dryRun: true,
      mode: "simulation",
      executesSteps: false,
      registersRun: false,
      inputPayload: '{"count":2}',
      inputValidationNodeId: "write",
      sideEffects: ["local_file_write"],
      requiresWriteBack: true,
      nodes: [{ id: "write", rollbackHint: "Remove the marker" }],
      simulation: {
        status: "blocked",
        output: null,
        trace: [{ stepId: "write", status: "blocked", reason: expect.stringContaining("mock") }],
      },
    });
    const json = JSON.parse(renderJson(result));
    expect(json).not.toHaveProperty("id");
    expect(json).not.toHaveProperty("status");
    expect(json).not.toHaveProperty("outputPayload");
    const human = await renderAsync(result, createOutputOptions());
    expect(human).toContain("No workflow steps executed; no run registered.");
    expect(human).toContain("local_file_write");
    expect(human).toContain("Remove the marker");
    expect(client.workflowInspect).toHaveBeenCalledOnce();
    expect(client.workflowRun).not.toHaveBeenCalled();
    expect(client.workflowGetRun).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("uses explicit mock envelopes and reports simulated output without a real run", async () => {
    const result = await preview('{"count":2}', {
      mocks: '{"write":{"data":{"count":3}}}',
    });
    expect(result.data).toMatchObject({
      mode: "simulation",
      simulation: {
        status: "completed",
        output: { count: 3 },
        trace: [{ stepId: "write", status: "mocked", output: { count: 3 } }],
      },
    });
    expect(client.workflowRun).not.toHaveBeenCalled();
    expect(client.workflowGetRun).not.toHaveBeenCalled();
  });

  it("both command entrypoints expose mock JSON and reject mocks for a real run", async () => {
    for (const name of ["run", "dry-run"]) {
      const command = createWorkflowCommand().commands.find((item) => item.name() === name);
      expect(command?.helpInformation()).toContain("--mocks");
    }
    await expect(preview('{"count":2}', { dryRun: false, mocks: "{}" })).rejects.toMatchObject({
      message: expect.stringContaining("--mocks requires"),
    });
    expect(client.workflowRun).not.toHaveBeenCalled();
  });

  it.each(["run", "dry-run"])(
    "routes %s through the same mock simulation with actual option parsing",
    async (name) => {
      const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      try {
        await createWorkflowCommand().parseAsync(
          [
            name,
            scriptFile.path,
            '{"count":2}',
            ...(name === "run" ? ["--dry-run"] : []),
            "--mocks",
            '{"write":{"data":{"count":7}}}',
            "--json",
            "--host",
            "127.0.0.1:1",
          ],
          { from: "user" },
        );
        expect(
          JSON.parse(output.mock.calls.map(([value]) => String(value)).join("")),
        ).toMatchObject({
          mode: "simulation",
          simulation: { status: "completed", output: { count: 7 } },
        });
        expect(client.workflowInspect).toHaveBeenCalledOnce();
        expect(client.workflowRun).not.toHaveBeenCalled();
      } finally {
        output.mockRestore();
      }
    },
  );

  it("merges preset overrides before input validation with one inspection", async () => {
    const result = await preview('{"count":3}', { preset: "smoke" });
    expect(result.data).toMatchObject({ inputPayload: '{"count":3}' });
    expect(client.workflowInspect).toHaveBeenCalledOnce();
    expect(client.workflowRun).not.toHaveBeenCalled();
  });

  it("accepts a preset without inline JSON", async () => {
    expect((await preview(undefined, { preset: "smoke" })).data).toMatchObject({
      inputPayload: '{"count":1}',
    });
  });

  it.each([
    ["{", {}, "JSON"],
    ["[]", {}, "record"],
    ["null", {}, "record"],
    ['{"count":"bad"}', {}, "schema validation"],
    ["{}", {}, "schema validation"],
    ['{"count":1,"extra":true}', {}, "schema validation"],
    [undefined, {}, "Provide input JSON"],
    [undefined, { preset: "missing" }, "preset not found"],
    ['{"count":1}', { node: "missing" }, "node not found"],
    ['{"count":1}', { background: true }, "--background cannot"],
    ['{"count":1}', { inputType: "node-input" }, "--input-type requires"],
    ['{"count":1}', { node: "write", inputType: "bad" }, "--input-type must"],
    ['{"count":1}', { node: "write", inputType: "node-input", preset: "smoke" }, "--preset cannot"],
    ['{"data":{"count":1}}', { node: "write", inputType: "node-input" }, "origin_input"],
  ])(
    "rejects invalid input %s with options %j without execution",
    async (input, options, error) => {
      await expect(preview(input, options)).rejects.toMatchObject({
        code: "WORKFLOW_RUN_FAILED",
        message: expect.stringContaining(error),
      });
      expect(client.workflowRun).not.toHaveBeenCalled();
      expect(client.workflowGetRun).not.toHaveBeenCalled();
      expect(client.close).toHaveBeenCalledOnce();
    },
  );

  it("validates direct node-input data using the selected schema", async () => {
    const input = {
      data: { count: 4 },
      origin_input: { count: 1 },
      workflow: { var: {} },
      node: { var: {} },
    };
    const result = await preview(JSON.stringify(input), { node: "write", inputType: "node-input" });
    expect(result.data).toMatchObject({
      inputPayload: JSON.stringify(input),
      targetNodeId: "write",
      targetInputMode: "node_input",
      inputValidationNodeId: "write",
    });
    input.data.count = 1.5;
    await expect(
      preview(JSON.stringify(input), { node: "write", inputType: "node-input" }),
    ).rejects.toMatchObject({ message: expect.stringContaining("schema validation") });
    expect(client.workflowRun).not.toHaveBeenCalled();
  });

  it("retains daemon inspection errors and closes the client", async () => {
    client.workflowInspect.mockResolvedValue({ error: "Invalid workflow definition" });
    await expect(preview('{"count":1}')).rejects.toMatchObject({
      code: "WORKFLOW_RUN_FAILED",
      message: "Failed to run workflow: Invalid workflow definition",
    });
    expect(client.workflowRun).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("keeps normal run execution and output unchanged without dry-run", async () => {
    const run = { id: "run-1", status: "succeeded", outputPayload: '{"data":{}}' };
    client.workflowRun.mockResolvedValue({ run });
    const result = await preview('{"count":1}', { dryRun: false });
    expect(result.data).toEqual(run);
    expect(client.workflowRun).toHaveBeenCalledOnce();
    expect(client.workflowInspect).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("normalizes relative filePath before validation without changing origin_input", async () => {
    const file = WorkflowScriptFileSchema.parse({
      ...scriptFile,
      script: {
        ...scriptFile.script,
        steps: [
          {
            ...scriptFile.script.steps[0],
            inputSchema: {
              type: "object",
              properties: { filePath: { type: "string", pattern: "^/tmp/" } },
            },
          },
        ],
      },
    });
    const envelope = {
      data: { filePath: "data.json" },
      origin_input: { filePath: "data.json" },
      workflow: { var: {} },
      node: { var: {} },
    };
    const plan = await buildWorkflowDryRunPlan({
      scriptFile: file,
      inputPayload: JSON.stringify(envelope),
      targetNodeId: "write",
      targetInputMode: "node_input",
    });
    expect(JSON.parse(plan.inputPayload)).toEqual({
      ...envelope,
      data: { filePath: "/tmp/data.json" },
    });
    const upstream = await buildWorkflowDryRunPlan({
      scriptFile: file,
      inputPayload: '{"filePath":"data.json"}',
    });
    expect(upstream.inputPayload).toBe('{"filePath":"/tmp/data.json"}');
  });

  it("finds nested targets while retaining all branches and launch-input validation", async () => {
    const file = WorkflowScriptFileSchema.parse({
      ...scriptFile,
      script: {
        ...scriptFile.script,
        steps: [
          {
            id: "route",
            type: "switch",
            inputSchema: scriptFile.script.steps[0].inputSchema,
            cases: [
              {
                equals: "write",
                steps: [
                  {
                    id: "loop",
                    type: "for",
                    mode: "number",
                    items: "{{data.count}}",
                    steps: [
                      {
                        id: "nested",
                        type: "bash",
                        initialCommand: "exit 1",
                        inputSchema: {
                          type: "object",
                          required: ["value"],
                          properties: { value: { type: "string" } },
                        },
                        sideEffects: ["nested_effect"],
                      },
                    ],
                  },
                ],
              },
            ],
            defaultSteps: [{ id: "skip", type: "python", code: 'output = {"data": {}}' }],
          },
        ],
      },
    });
    const plan = await buildWorkflowDryRunPlan({
      scriptFile: file,
      inputPayload: '{"count":2}',
      targetNodeId: "nested",
    });
    expect(plan).toMatchObject({
      nodeCount: 4,
      sideEffects: ["nested_effect"],
      targetNodeId: "nested",
      inputValidationNodeId: "route",
    });
    expect(plan.nodes.map((node) => node.id).toSorted()).toEqual([
      "loop",
      "nested",
      "route",
      "skip",
    ]);
    await expect(
      buildWorkflowDryRunPlan({
        scriptFile: file,
        inputPayload: '{"value":"upstream"}',
        targetNodeId: "nested",
      }),
    ).rejects.toThrow("schema validation");
  });

  it("rejects an unsupported daemon contract before inspecting or executing", async () => {
    client.getLastServerInfoMessage.mockReturnValue(null);
    await expect(preview('{"count":1}')).rejects.toMatchObject({
      code: "WORKFLOW_COMMAND_PROTOCOL_UNSUPPORTED",
    });
    expect(client.workflowInspect).not.toHaveBeenCalled();
    expect(client.workflowRun).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledOnce();
  });
});
