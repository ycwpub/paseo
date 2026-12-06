import { describe, expect, it } from "vitest";
import { simulateWorkflow } from "./simulation.js";
import { WorkflowScriptSchema, type WorkflowStep } from "./types.js";

const bash = (id: string, extras = {}): WorkflowStep => ({
  id,
  type: "bash",
  initialCommand: "must never execute",
  ...extras,
});
function script(steps: WorkflowStep[], extras = {}) {
  return WorkflowScriptSchema.parse({
    apiVersion: "paseo.sh/workflow/v1",
    kind: "Workflow",
    version: 1,
    name: "Simulation",
    steps,
    ...extras,
  });
}
const run = (steps: WorkflowStep[], input = {}, extras = {}) =>
  simulateWorkflow({ script: script(steps), inputPayload: JSON.stringify(input), ...extras });

describe("pure workflow simulation", () => {
  it("validates switch case links within each branch rather than across branches", async () => {
    const result = await run(
      [
        {
          id: "route",
          type: "switch",
          cases: [
            { equals: "yes", steps: [bash("a", { nextStepId: "b" }), bash("b")] },
            { equals: "no", steps: [bash("c")] },
          ],
        },
      ],
      { control: "yes" },
      { mocks: { a: { data: {} }, b: { data: { answer: 42 } } } },
    );
    expect(result).toMatchObject({ status: "completed", output: { answer: 42 } });
    const invalid = await run([
      {
        id: "route",
        type: "switch",
        cases: [
          { equals: "yes", steps: [bash("a", { nextStepId: "b" })] },
          { equals: "no", steps: [bash("b")] },
        ],
      },
    ]);
    expect(invalid).toMatchObject({
      status: "failed",
      error: expect.stringContaining("missing downstream"),
    });
  });

  it("selects only the actual case with case-insensitive runtime semantics", async () => {
    const result = await run(
      [
        {
          id: "route",
          type: "switch",
          switchVar: "{{data.control}}",
          cases: [{ equals: "YES", steps: [bash("yes")] }],
          defaultSteps: [bash("no")],
        },
      ],
      { control: "yes" },
      { mocks: { yes: { data: { answer: 42 } } } },
    );
    expect(result.status).toBe("completed");
    expect(result.trace.map((entry) => entry.stepId)).toEqual(["route", "yes"]);
    expect(result.trace[0].decision).toEqual({ kind: "switch", value: "yes", caseIndex: 0 });
    expect(result.output).toEqual({ answer: 42 });
  });

  it("uses default on missing switch paths and preserves data for an empty branch", async () => {
    const result = await run(
      [
        {
          id: "route",
          type: "switch",
          cases: [{ equals: "yes", steps: [] }],
        },
      ],
      { value: 1 },
    );
    expect(result.status).toBe("completed");
    expect(result.output).toEqual({ value: 1 });
    expect(result.trace[0].decision).toMatchObject({ kind: "switch", caseIndex: null });
  });

  it.each(["bash", "python", "agent"] as const)(
    "blocks %s without inventing output",
    async (type) => {
      let step: WorkflowStep = bash("external");
      if (type === "python") step = { id: "external", type, code: "raise Exception()" };
      if (type === "agent")
        step = { id: "external", type, initialPrompt: "do work", config: { provider: "claude" } };
      const result = await run([step, bash("later")]);
      expect(result).toMatchObject({
        status: "blocked",
        output: null,
        trace: [{ stepId: "external", status: "blocked" }],
      });
      expect(result.nodeOutputs).toEqual({});
    },
  );

  it("resolves nested mappings, inline paths and node outputs then follows explicit links", async () => {
    const result = await run(
      [
        bash("a", { nextStepId: "c" }),
        bash("unreachable"),
        bash("c", {
          inputs: { nested: ["{{nodes.a.outputs.n}}"], text: "n={{data.n}}" },
          nextStepId: null,
        }),
        bash("also-unreachable"),
      ],
      {},
      { mocks: { a: { data: { n: 2 } }, c: { data: { done: true } } } },
    );
    expect(result.status).toBe("completed");
    expect(result.trace.map((entry) => entry.stepId)).toEqual(["a", "c"]);
    expect(result.trace[1].input?.data).toEqual({ nested: [2], text: "n=2" });
  });

  it("preserves serial loop entry data while applying declared workflow and loop modifications", async () => {
    const definition = script(
      [
        {
          id: "loop",
          type: "for",
          items: "{{data.items}}",
          loopVariables: { sum: { type: "int64" } },
          steps: [
            bash("body", {
              inputs: {
                item: "{{loop.var.item}}",
                index: "{{loop.var.index}}",
                sum: "{{loop.var.sum}}",
                total: "{{workflow.var.total}}",
                original: "{{origin_input.items}}",
              },
            }),
          ],
        },
      ],
      { variables: { total: { type: "int64" } } },
    );
    const input = JSON.stringify({ items: ["a", "b"] });
    const result = await simulateWorkflow({
      script: definition,
      inputPayload: input,
      mocks: {
        body: [
          {
            data: { last: "a" },
            modify: { workflow: { var: { total: "1" } }, loop: { var: { sum: "2" } } },
          },
          { data: { last: "b" }, modify: { workflow: { var: { total: "3" } } } },
        ],
      },
    });
    expect(result.status).toBe("completed");
    expect(result.output).toEqual({ last: "b" });
    expect(result.workflowVariables).toEqual({ total: "3" });
    expect(
      result.trace
        .filter((entry) => entry.stepId === "body")
        .map((entry) => [entry.iterationPath, entry.input?.data]),
    ).toEqual([
      [[0], { item: "a", index: 0, sum: "0", total: "0", original: ["a", "b"] }],
      [[1], { item: "b", index: 1, sum: "2", total: "1", original: ["a", "b"] }],
    ]);
    expect(input).toBe('{"items":["a","b"]}');
  });

  it("counts down number items and checks continue/break after children", async () => {
    const result = await run(
      [
        {
          id: "loop",
          type: "for",
          mode: "number",
          items: "{{data.n}}",
          continueWhen: "{{data.skip}}",
          breakWhen: "{{data.stop}}",
          steps: [bash("body"), bash("tail")],
        },
      ],
      { n: 3 },
      {
        mocks: {
          body: [{ data: { skip: true } }, { data: { stop: true } }],
        },
      },
    );
    expect(result.status).toBe("completed");
    const bodies = result.trace.filter((entry) => entry.stepId === "body");
    expect(bodies.map((entry) => entry.input?.loop?.var.item)).toEqual([3, 2]);
    expect(bodies.map((entry) => entry.control)).toEqual(["continue", "break"]);
    expect(result.output).toEqual({ stop: true });
  });

  it("restores the outer loop context after a nested loop", async () => {
    const result = await run(
      [
        {
          id: "outer",
          type: "for",
          items: "{{data.items}}",
          steps: [
            {
              id: "inner",
              type: "for",
              mode: "number",
              items: "{{data.n}}",
              steps: [bash("body")],
            },
            bash("tail", { inputs: { item: "{{loop.var.item}}" } }),
          ],
        },
      ],
      { items: ["outer"], n: 1 },
      { mocks: { body: { data: {} }, tail: { data: {} } } },
    );
    expect(result.status).toBe("completed");
    expect(result.trace.find((entry) => entry.stepId === "tail")?.input?.data).toEqual({
      item: "outer",
    });
    expect(result.trace.find((entry) => entry.stepId === "body")?.iterationPath).toEqual([0, 0]);
  });

  it("simulates only a nested target and bypasses its mappings for direct node input", async () => {
    const steps: WorkflowStep[] = [
      {
        id: "route",
        type: "switch",
        cases: [
          {
            equals: "yes",
            steps: [bash("target", { inputs: { missing: "{{nodes.unrun.outputs.value}}" } })],
          },
        ],
      },
    ];
    const direct = {
      data: { value: 2 },
      origin_input: { value: 1 },
      workflow: { var: { token: "provided" } },
      node: { var: {} },
    };
    const result = await run(steps, direct, {
      targetNodeId: "target",
      targetInputMode: "node_input",
      mocks: { target: { data: { ok: true } } },
    });
    expect(result.status).toBe("completed");
    expect(result.trace.map((entry) => entry.stepId)).toEqual(["target"]);
    expect(result.trace[0].input).toEqual(direct);
    const upstream = await run(
      steps,
      {},
      { targetNodeId: "target", mocks: { target: { data: {} } } },
    );
    expect(upstream).toMatchObject({
      status: "failed",
      error: expect.stringContaining("path not found"),
    });
  });

  it("fails invalid input/output schemas and failed mock responses before downstream execution", async () => {
    const schema = { type: "object", required: ["n"], properties: { n: { type: "integer" } } };
    for (const [extras, input, mocks, message] of [
      [{ inputSchema: schema }, { n: "bad" }, { data: {} }, "schema validation"],
      [{ outputSchema: schema }, {}, { data: { n: "bad" } }, "schema validation"],
      [{}, {}, { data: {}, base_resp: { status_code: 1, status_msg: "no" } }, "no"],
      [{}, {}, {}, "data"],
    ] as const) {
      const result = await run([bash("body", extras), bash("tail")], input, {
        mocks: { body: mocks },
      });
      expect(result.status).toBe("failed");
      expect(result.error).toContain(message);
      expect(result.output).toBeNull();
      expect(result.nodeOutputs).toEqual({});
    }
  });

  it("validates variable updates atomically without inventing successful nodes", async () => {
    const result = await simulateWorkflow({
      script: script([bash("body")], { variables: { n: { type: "int64" } } }),
      inputPayload: "{}",
      mocks: { body: { data: {}, modify: { workflow: { var: { n: "1", unknown: "x" } } } } },
    });
    expect(result.status).toBe("failed");
    expect(result.workflowVariables).toEqual({ n: "0" });
    expect(result.trace[0].status).toBe("failed");
  });

  it("blocks exhausted mock sequences, relative paths and nondeterministic parallel loops", async () => {
    const loop: WorkflowStep = {
      id: "loop",
      type: "for",
      mode: "number",
      items: "{{data.n}}",
      steps: [bash("body")],
    };
    const exhausted = await run([loop], { n: 2 }, { mocks: { body: [{ data: {} }] } });
    expect(exhausted.status).toBe("blocked");
    expect(exhausted.trace.at(-1)?.reason).toContain("mock");
    const relative = await run([bash("body")], { filePath: "relative.json" });
    expect(relative).toMatchObject({
      status: "blocked",
      error: expect.stringContaining("relative"),
    });
    const parallel = await run([{ ...loop, executionMode: "parallel", concurrency: 2 }], { n: 2 });
    expect(parallel).toMatchObject({
      status: "blocked",
      error: expect.stringContaining("Parallel"),
    });
  });

  it("bounds unlimited true loops and empty-body iterations and allows an early break", async () => {
    const loop: WorkflowStep = {
      id: "loop",
      type: "for",
      mode: "true",
      maxIterations: 0,
      steps: [bash("body")],
    };
    const bounded = await run(
      [loop],
      {},
      { mocks: { body: { data: {} } }, maxSteps: 5, maxIterations: 3 },
    );
    expect(bounded.status).toBe("blocked");
    expect(bounded.trace.length).toBeLessThanOrEqual(5);
    expect(bounded.error).toContain("budget");
    const breaks = await run(
      [{ ...loop, breakWhen: "{{data.stop}}" }],
      {},
      { mocks: { body: { data: { stop: true } } } },
    );
    expect(breaks.status).toBe("completed");
  });

  it("skips a zero-count loop and rejects invalid graphs, targets and mock keys", async () => {
    const loop: WorkflowStep = {
      id: "loop",
      type: "for",
      mode: "number",
      items: "{{data.n}}",
      steps: [bash("body")],
    };
    expect(await run([loop], { n: 0 })).toMatchObject({ status: "completed", output: { n: 0 } });
    expect(await run([bash("a", { nextStepId: "a" })])).toMatchObject({
      status: "failed",
      error: expect.stringContaining("itself"),
    });
    expect(await run([bash("a")], {}, { targetNodeId: "missing" })).toMatchObject({
      status: "failed",
      error: expect.stringContaining("not found"),
    });
    expect(await run([bash("a")], {}, { mocks: { typo: { data: {} } } })).toMatchObject({
      status: "failed",
      error: expect.stringContaining("mock"),
    });
  });

  it("rejects invalid unselected branch links just as runtime inspection does", async () => {
    const result = await run(
      [
        {
          id: "route",
          type: "switch",
          cases: [{ equals: "yes", steps: [] }],
          defaultSteps: [bash("invalid", { nextStepId: "missing" })],
        },
      ],
      { control: "yes" },
    );
    expect(result).toMatchObject({
      status: "failed",
      output: null,
      error: expect.stringContaining("missing downstream"),
    });
  });

  it("validates downstream mappings and workflow output instead of assuming success", async () => {
    const schema = { type: "object", required: ["n"], properties: { n: { type: "integer" } } };
    const mapping = await run(
      [bash("source"), bash("target", { inputSchema: schema, inputs: { n: "{{data.n}}" } })],
      {},
      { mocks: { source: { data: { n: "bad" } }, target: { data: { n: 1 } } } },
    );
    expect(mapping.status).toBe("failed");
    expect(mapping.trace.at(-1)).toMatchObject({
      stepId: "target",
      status: "failed",
      output: null,
    });
    const output = await simulateWorkflow({
      script: script([bash("source")], { outputSchema: schema }),
      inputPayload: "{}",
      mocks: { source: { data: { n: "bad" } } },
    });
    expect(output).toMatchObject({
      status: "failed",
      output: null,
      error: expect.stringContaining("Workflow output"),
    });
  });

  it("retains strict boolean loop controls and int64 range validation", async () => {
    const condition = await run(
      [
        {
          id: "loop",
          type: "for",
          mode: "number",
          items: "{{data.n}}",
          breakWhen: "{{data.stop}}",
          steps: [bash("body")],
        },
      ],
      { n: 1 },
      { mocks: { body: { data: { stop: "true" } } } },
    );
    expect(condition).toMatchObject({
      status: "failed",
      error: expect.stringContaining("boolean"),
    });
    const overflow = await simulateWorkflow({
      script: script([bash("body")], { variables: { n: { type: "int64" } } }),
      inputPayload: "{}",
      mocks: { body: { data: {}, modify: { workflow: { var: { n: "9223372036854775808" } } } } },
    });
    expect(overflow.status).toBe("failed");
    expect(overflow.workflowVariables).toEqual({ n: "0" });
  });
});
