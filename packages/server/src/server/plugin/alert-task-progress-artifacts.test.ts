import {
  mkdtemp,
  writeFile,
  mkdir,
  rm,
  symlink,
  rename,
  realpath,
  readFile,
  stat,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AlertTroubleshooterTaskSchema } from "@getpaseo/protocol/messages";
import { argosAgentArtifactPaths } from "./argos-agent-artifact-store.js";
import { bambooAgentArtifactPaths } from "./bamboo-agent-artifact-store.js";
import {
  OriginalArtifactReader,
  digest,
  originalProgressArtifacts,
  originalPublicationTitle,
} from "./alert-task-progress-artifacts.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function inputsFixture(plugin: "argos" | "bamboo" = "argos") {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "progress-reader-inputs-"));
  roots.push(cwd);
  const paths = (plugin === "argos" ? argosAgentArtifactPaths : bambooAgentArtifactPaths)({
    workspaceCwd: cwd,
    queueItemId: "queue-1",
    resultId: "123",
    attempt: 1,
  });
  const task = AlertTroubleshooterTaskSchema.parse({
    id: "queue-1",
    recordId: "record",
    uniqueId: "123",
    resultId: "123",
    tableDate: "20261206",
    messageId: "msg",
    trigger: "table",
    status: "pending",
    attempts: 1,
    queuedAt: "2026-12-06T00:00:00Z",
    updatedAt: "2026-12-06T00:00:00Z",
    agentId: null,
    error: null,
    originalResources: {
      workspaceId: "workspace",
      workspaceCwd: cwd,
      resultDirectory: paths.runDirectory,
      workItemsFile: paths.workItems,
      originalArtifactAttempt: 1,
      stageAgents: [],
      recordWorkflowRefs: {
        baseToken: "base",
        tableId: "table",
        parentWikiToken: "parent",
        targetSpaceId: "space",
      },
    },
  });
  const item = {
    result_id: "123",
    record_id: "record",
    rule_id: "rule",
    base_token: "base",
    table_id: "table",
    parent_wiki_token: "parent",
    target_space_id: "space",
  };
  const files = [paths.workItem, paths.workItems, paths.runInput];
  const values = [
    [item],
    [item],
    {
      version: 1,
      result_id: "123",
      queue_item_id: task.id,
      attempt: 1,
      trigger: task.trigger,
      writeback_owner: "parent_orchestrator",
    },
  ];
  for (const [index, file] of files.entries()) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(values[index]));
  }
  const inputs = {
    complete: true,
    hashes: Object.fromEntries(
      await Promise.all(files.map(async (file) => [file, digest(await readFile(file))])),
    ),
  };
  const receipts = {
    version: 1,
    taskId: task.id,
    resultId: task.resultId,
    resources: { ...task.originalResources, stageAgents: undefined },
    agents: [],
    round: 1,
    operations: { inputs },
  };
  await writeFile(
    path.join(paths.runDirectory, "pipeline-receipts.json"),
    JSON.stringify(receipts),
  );
  return { task, paths, files, inputs };
}
describe("allowlisted original files", () => {
  it.each(["argos", "bamboo"] as const)(
    "I1 keeps original %s run association independent of current dispatch",
    async (plugin) => {
      const f = await inputsFixture(plugin);
      const before = await Promise.all(
        f.files.map(async (file) => [await readFile(file), (await stat(file)).mtimeMs]),
      );
      f.task.trigger = "manual";
      f.task.attempts += 1;
      const bound = await originalProgressArtifacts(plugin, f.task);
      expect(bound).not.toBeNull();
      expect(
        await Promise.all(
          f.files.map(async (file) => [await readFile(file), (await stat(file)).mtimeMs]),
        ),
      ).toEqual(before);
    },
  );
  it.each(["argos", "bamboo"] as const)(
    "I1 still requires a valid original %s trigger shape",
    async (plugin) => {
      const f = await inputsFixture(plugin);
      const input = JSON.parse(await readFile(f.paths.runInput, "utf8"));
      for (const trigger of [undefined, null, "", 1, "unsupported"]) {
        await writeFile(f.paths.runInput, JSON.stringify({ ...input, trigger }));
        const receiptFile = path.join(f.paths.runDirectory, "pipeline-receipts.json");
        const receipt = JSON.parse(await readFile(receiptFile, "utf8"));
        receipt.operations.inputs.hashes[f.paths.runInput] = digest(
          await readFile(f.paths.runInput),
        );
        await writeFile(receiptFile, JSON.stringify(receipt));
        expect(await originalProgressArtifacts(plugin, f.task)).toBeNull();
      }
    },
  );
  it.each(["bamboo", "argos"] as const)(
    "I1 still rejects original %s run identity and ownership drift",
    async (plugin) => {
      const f = await inputsFixture(plugin);
      f.task.trigger = "manual";
      const input = JSON.parse(await readFile(f.paths.runInput, "utf8"));
      for (const drift of [
        { version: 2 },
        { queue_item_id: "other" },
        { result_id: "other" },
        { attempt: 2 },
        { writeback_owner: "other" },
      ]) {
        await writeFile(f.paths.runInput, JSON.stringify({ ...input, ...drift }));
        const receiptFile = path.join(f.paths.runDirectory, "pipeline-receipts.json");
        const receipt = JSON.parse(await readFile(receiptFile, "utf8"));
        receipt.operations.inputs.hashes[f.paths.runInput] = digest(
          await readFile(f.paths.runInput),
        );
        await writeFile(receiptFile, JSON.stringify(receipt));
        expect(await originalProgressArtifacts(plugin, f.task)).toBeNull();
      }
    },
  );
  it("quality I4 inputs accepts canonical original Argos association and captured/current agreement", async () => {
    const f = await inputsFixture();
    const bound = (await originalProgressArtifacts("argos", f.task))!;
    expect(bound.receipts?.operations.inputs).toEqual(f.inputs);
    expect(await bound.reader.matches(f.inputs.hashes, f.files)).toBe(true);
    for (const file of [f.paths.workItems, f.paths.runInput]) {
      const original = await readFile(file);
      await writeFile(file, original.toString("utf8") + "\n");
      expect(await bound.reader.matches(f.inputs.hashes, f.files)).toBe(false);
      await writeFile(file, original);
    }
    expect(await bound.reader.matches(f.inputs.hashes, f.files)).toBe(true);
    const original = await readFile(f.paths.runInput);
    await writeFile(f.paths.runInput, original.toString("utf8") + "\n");
    expect(await bound.reader.json(f.paths.runInput)).toEqual(
      JSON.parse(original.toString("utf8")),
    );
    await writeFile(f.paths.runInput, original);
    expect(await bound.reader.matches(f.inputs.hashes, f.files)).toBe(false);
  });
  it.each(["workItem", "workItems", "runInput"] as const)(
    "quality I4 inputs rejects original Argos association after %s byte drift",
    async (field) => {
      const f = await inputsFixture();
      const file = f.paths[field];
      const original = await readFile(file);
      expect(f.inputs.hashes[file]).toBe(digest(original));
      await writeFile(file, original.toString("utf8") + "\n");
      expect(await originalProgressArtifacts("argos", f.task)).toBeNull();
    },
  );
  it("quality I4 binds consumed JSON bytes even after the recorded file is restored", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "progress-reader-"));
    roots.push(cwd);
    const dir = path.join(cwd, "results");
    const file = path.join(dir, "run-summary.json");
    await mkdir(dir);
    const original = '{"ready_to_report_complete":false}';
    const changed = '{"ready_to_report_complete":true}';
    await writeFile(file, changed);
    const reader = (await OriginalArtifactReader.create(cwd, dir, [file]))!;
    expect(await reader.json(file)).toEqual({ ready_to_report_complete: true });
    await writeFile(file, original);
    const before = [await readFile(file), (await stat(file)).mtimeMs];
    expect(await reader.matches({ [file]: digest(original) }, [file])).toBe(false);
    expect([await readFile(file), (await stat(file)).mtimeMs]).toEqual(before);
    const fresh = (await OriginalArtifactReader.create(cwd, dir, [file]))!;
    expect(await fresh.json(file)).toEqual({ ready_to_report_complete: false });
    expect(await fresh.matches({ [file]: digest(original) }, [file])).toBe(true);
    await writeFile(file, changed);
    expect(await fresh.matches({ [file]: digest(original) }, [file])).toBe(false);
  });
  it.each(["relative", "absolute"] as const)(
    "material buffer contract preserves captured, current and recorded agreement (%s keys)",
    async (keys) => {
      const cwd = await mkdtemp(path.join(os.tmpdir(), "progress-reader-"));
      roots.push(cwd);
      const dir = path.join(cwd, "results");
      const file = path.join(dir, "123-prepared-data.json");
      await mkdir(dir);
      await writeFile(file, '{"original":true}');
      const reader = (await OriginalArtifactReader.create(cwd, dir, [file]))!;
      const bytes = (await reader.bytes(file))!;
      const key = keys === "relative" ? path.basename(file) : file;
      const recorded = { [key]: digest(bytes) };
      const captured = { [file]: digest(bytes) };
      const before = [await readFile(file), (await stat(file)).mtimeMs];
      expect(await reader.matchesRecorded(recorded, [file], captured)).toBe(true);
      expect(await reader.matchesRecorded({}, [file], captured)).toBe(false);
      expect(
        await reader.matchesRecorded(
          { ...recorded, "../123-prepared-data.json": digest(bytes) },
          [file],
          captured,
        ),
      ).toBe(false);
      expect(
        await reader.matchesRecorded(
          {
            [file]: digest(bytes),
            [path.basename(file)]: digest(bytes),
          },
          [file],
          captured,
        ),
      ).toBe(false);
      expect(
        await reader.matchesRecorded(recorded, [file], { ["/etc/passwd"]: digest(bytes) }),
      ).toBe(false);
      await writeFile(file, '{"original":false}');
      expect(await reader.matchesRecorded(recorded, [file], captured)).toBe(false);
      expect(before[0]).toEqual(bytes);
      await writeFile(file, bytes);
      const restored = [await readFile(file), (await stat(file)).mtimeMs];
      expect(await reader.matchesRecorded(recorded, [file], captured)).toBe(true);
      expect([await readFile(file), (await stat(file)).mtimeMs]).toEqual(restored);
    },
  );
  it.each(["root", "parent"] as const)(
    "native SPEC rejects in-workspace %s redirection at creation and reads",
    async (kind) => {
      const cwd = await mkdtemp(path.join(os.tmpdir(), "progress-reader-"));
      roots.push(cwd);
      const dir = path.join(cwd, "parent", "results");
      const file = path.join(dir, "result.json");
      await mkdir(dir, { recursive: true });
      await writeFile(file, '{"original":true}');
      const reader = (await OriginalArtifactReader.create(cwd, dir, [file]))!;
      const before = [await readFile(file), (await stat(file)).mtimeMs];
      const displaced = kind === "root" ? dir : path.dirname(dir);
      const foreign = path.join(cwd, "foreign");
      await rename(displaced, foreign);
      await symlink(foreign, displaced);
      expect(await OriginalArtifactReader.create(cwd, dir, [file])).toBeNull();
      expect(await reader.bytes(file)).toBeNull();
      expect([await readFile(file), (await stat(file)).mtimeMs]).toEqual(before);
    },
  );
  it("native SPEC accepts normalized system cwd without accepting captured subdirectory aliases", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "progress-reader-"));
    roots.push(cwd);
    const realCwd = await realpath(cwd);
    const dir = path.join(cwd, "results");
    const file = path.join(dir, "result.json");
    await mkdir(dir);
    await writeFile(file, "{}");
    const reader = await OriginalArtifactReader.create(cwd, dir, [file]);
    expect(reader?.root).toBe(path.join(realCwd, "results"));
    expect(await reader?.bytes(file)).toEqual(Buffer.from("{}"));
  });
  it("rejects traversal and refuses unlisted paths without opening them", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "progress-reader-"));
    roots.push(cwd);
    const dir = path.join(cwd, "results");
    await mkdir(dir);
    const file = path.join(dir, "result.json");
    await writeFile(file, "{}");
    expect(await OriginalArtifactReader.create(cwd, `${dir}/../results`, [file])).toBeNull();
    const reader = (await OriginalArtifactReader.create(cwd, dir, [file]))!;
    expect(await reader.bytes("/etc/passwd")).toBeNull();
    expect(await reader.bytes(file)).not.toBeNull();
    expect(await reader.matchesRecorded({ "result.json": "a".repeat(64) }, [file])).toBe(false);
    expect(await reader.matchesRecorded({ "../results/result.json": "a".repeat(64) }, [file])).toBe(
      false,
    );
  });
  it("rejects a symlinked result directory escaping the original workspace", async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "progress-reader-"));
    roots.push(cwd);
    const outside = await mkdtemp(path.join(os.tmpdir(), "progress-reader-outside-"));
    roots.push(outside);
    await symlink(outside, path.join(cwd, "results"));
    expect(await OriginalArtifactReader.create(cwd, path.join(cwd, "results"), [])).toBeNull();
  });
  it("uses authoritative title calendar date and Shanghai timezone, not inspection date", () => {
    expect(
      originalPublicationTitle({
        result_id: "123",
        task_name: " Alert ",
        task_time: "2026-12-05T20:00:00Z",
      }),
    ).toBe("123:Alert:20261206排查结果");
    expect(
      originalPublicationTitle({ result_id: "123", task_name: "Alert", task_date: "20251205" }),
    ).toBe("123:Alert:20251205排查结果");
    expect(
      originalPublicationTitle({ result_id: "123", task_name: "Alert", task_time: "bad" }),
    ).toBeNull();
  });
});
