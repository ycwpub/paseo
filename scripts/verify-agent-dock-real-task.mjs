import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sandbox = JSON.parse(
  await readFile(path.join(root, ".dev/agent-dock-sandbox/sandbox.json"), "utf8"),
);
assert.equal(sandbox.home, path.join(root, ".dev/agent-dock-sandbox/home"));
assert.notEqual(sandbox.port, 6767);
const execute = promisify(execFile);
const cli = async (...args) => {
  const { stdout } = await execute(
    process.execPath,
    [sandbox.entrypoint, ...args, "--home", sandbox.home, "--json"],
    { cwd: root, timeout: 90_000, maxBuffer: 8 * 1024 * 1024 },
  );
  return JSON.parse(stdout);
};
const rpc = async (method, input = {}) =>
  (await cli("workbench", method, "--input", JSON.stringify(input))).output;
assert.ok((await rpc("companion.snapshot")).mainAgentId, "Adopt a real sandbox Agent first");
const planned = await rpc("companion.command", {
  type: "task.plan",
  title: "Prompt export verification",
  notes: "只回复 AGENTDOCK_EXACT_PROMPT_OK。不要调用任何工具，不要发消息，不要修改文件。",
  doneWhen: ["返回 AGENTDOCK_EXACT_PROMPT_OK"],
  inheritCwd: true,
});
const taskId = planned.tasks.at(-1).id;
const started = await rpc("companion.command", { type: "task.start", taskId });
const task = started.tasks.find((item) => item.id === taskId);
await cli("agent", "wait", task.agentId, "--timeout", "60s");
const history = await cli("logs", task.agentId, "--tail", "20");
assert.ok(
  history.items.some(
    (item) => item.type === "assistant_message" && item.text.includes("AGENTDOCK_EXACT_PROMPT_OK"),
  ),
);
const exported = await rpc("creative.trace.export", { agentId: task.agentId, format: "json" });
const trace = JSON.parse(exported.content);
assert.equal(trace.requests.length, 1);
assert.equal(trace.requests[0].original.notes, task.notes);
assert.equal(trace.requests[0].sentPrompt, task.requests[0].sentPrompt);
assert.equal(await readFile(exported.path, "utf8"), exported.content);
await rpc("companion.command", {
  type: "task.review",
  taskId,
  verdict: "accepted",
  checks: [
    {
      criterion: task.doneWhen[0],
      met: true,
      evidence: "Real native provider timeline contains AGENTDOCK_EXACT_PROMPT_OK",
    },
  ],
});
await cli("plugin", "reload", "agent-dock-workbench");
const restored = await rpc("companion.snapshot");
assert.equal(restored.tasks.find((item) => item.id === taskId).state, "accepted");
assert.equal(restored.tasks.find((item) => item.id === taskId).requests.length, 1);
console.log(
  JSON.stringify(
    {
      taskId,
      agentId: task.agentId,
      state: "accepted",
      requests: trace.requests.length,
      exportOnDisk: true,
      pluginReloadRestored: true,
    },
    null,
    2,
  ),
);
