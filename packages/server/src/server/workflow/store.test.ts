import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkflowRunSchema } from "@getpaseo/protocol/workflow/types";
import { WorkflowRunStore } from "./store.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("WorkflowRunStore", () => {
  function historicalRun(steps: unknown[]) {
    return {
      id: "historical-run",
      scriptPath: "/tmp/historical-workflow.json",
      scriptSnapshot: {
        apiVersion: "paseo.sh/workflow/v1",
        kind: "Workflow",
        version: 1,
        name: "历史工作流",
        steps,
      },
      status: "failed",
      inputFilePath: "/tmp/input.json",
      outputFilePath: null,
      control: "",
      error: "历史执行错误",
      startedAt: "2026-12-01T00:00:00.000Z",
      endedAt: "2026-12-01T00:00:01.000Z",
      nodeRuns: [],
    };
  }

  const command = { id: "command", type: "bash", initialCommand: "echo test" };
  const legacyLoop = {
    id: "loop",
    type: "for",
    mode: "items",
    items: "{{data.items}}",
    steps: [command],
  };

  it.each([
    ["顶层循环", [legacyLoop]],
    ["循环嵌套", [{ ...legacyLoop, steps: [{ ...legacyLoop, id: "inner" }] }]],
    [
      "条件分支",
      [{ id: "switch", type: "switch", cases: [{ equals: true, steps: [legacyLoop] }] }],
    ],
    [
      "默认分支",
      [
        {
          id: "switch",
          type: "switch",
          cases: [{ equals: true, steps: [command] }],
          defaultSteps: [legacyLoop],
        },
      ],
    ],
  ])("读取旧 items 模式的%s，保留原始快照文件", async (_, steps) => {
    const directory = await mkdtemp(join(tmpdir(), "paseo-workflow-store-"));
    tempDirs.push(directory);
    const path = join(directory, "historical-run.json");
    const original = JSON.stringify(historicalRun(steps));
    await writeFile(path, original);
    const onInvalidRun = vi.fn();
    const store = new WorkflowRunStore(directory, onInvalidRun);

    const run = await store.get("historical-run");
    expect(run).not.toBeNull();
    expect(WorkflowRunSchema.safeParse(run).success).toBe(true);
    expect(JSON.stringify(run?.scriptSnapshot)).not.toContain('"mode":"items"');
    expect(run?.error).toBe("历史执行错误");
    expect(await store.list()).toEqual([run]);
    expect(onInvalidRun).not.toHaveBeenCalled();
    expect(await readFile(path, "utf8")).toBe(original);
  });

  it("读取已移除的 v2 历史快照，保留原始 inputContract", async () => {
    const directory = await mkdtemp(join(tmpdir(), "paseo-workflow-store-"));
    tempDirs.push(directory);
    const path = join(directory, "historical-run.json");
    const run = historicalRun([command]);
    const original = JSON.stringify({
      ...run,
      status: "succeeded",
      scriptSnapshot: {
        ...run.scriptSnapshot,
        version: 2,
        inputContract: {
          properties: { project: { type: "string" } },
          required: ["project"],
          additionalProperties: false,
        },
      },
    });
    await writeFile(path, original);
    const onInvalidRun = vi.fn();
    const store = new WorkflowRunStore(directory, onInvalidRun);

    const restored = await store.get("historical-run");
    expect(restored?.status).toBe("succeeded");
    expect(restored?.scriptSnapshot.version).toBe(1);
    expect(WorkflowRunSchema.safeParse(restored).success).toBe(true);
    expect(onInvalidRun).not.toHaveBeenCalled();
    expect(await readFile(path, "utf8")).toBe(original);
  });

  it("历史兼容不放宽新运行的快照校验", async () => {
    const directory = await mkdtemp(join(tmpdir(), "paseo-workflow-store-"));
    tempDirs.push(directory);
    const store = new WorkflowRunStore(directory);
    const valid = WorkflowRunSchema.parse(historicalRun([command]));
    const { id: _, ...input } = valid;

    await expect(
      store.create({
        ...input,
        scriptSnapshot: {
          ...input.scriptSnapshot,
          steps: [{ ...legacyLoop, mode: "items" } as never],
        },
      }),
    ).rejects.toThrow();
  });

  it("继续报告未知的循环模式", async () => {
    const directory = await mkdtemp(join(tmpdir(), "paseo-workflow-store-"));
    tempDirs.push(directory);
    await writeFile(
      join(directory, "historical-run.json"),
      JSON.stringify(historicalRun([{ ...legacyLoop, mode: "unknown" }])),
    );
    const onInvalidRun = vi.fn();
    const store = new WorkflowRunStore(directory, onInvalidRun);

    expect(await store.list()).toEqual([]);
    expect(onInvalidRun).toHaveBeenCalledTimes(1);
  });

  it("skips incompatible persisted runs without blocking daemon startup", async () => {
    const directory = await mkdtemp(join(tmpdir(), "paseo-workflow-store-"));
    tempDirs.push(directory);
    const invalidPath = join(directory, "legacy-run.json");
    await writeFile(
      invalidPath,
      JSON.stringify({
        id: "legacy-run",
        scriptSnapshot: {
          version: 1,
          name: "Legacy workflow",
          steps: [{ id: "agent", type: "agent", outputType: "answer" }],
        },
      }),
    );
    const onInvalidRun = vi.fn();
    const store = new WorkflowRunStore(directory, onInvalidRun);

    await expect(store.list()).resolves.toEqual([]);
    await expect(store.get("legacy-run")).resolves.toBeNull();
    expect(onInvalidRun).toHaveBeenCalledTimes(1);
    expect(onInvalidRun).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: invalidPath,
        error: expect.anything(),
      }),
    );
  });
});
