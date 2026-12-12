import { expect, test } from "vitest";
import { writeFile } from "node:fs/promises";
import { fixture } from "../companion/fixtures.js";
import { readTaskRequests } from "./task-requests.js";
import { exportTrace } from "./trace.js";

test("exports only durable requests matched to the accepted native message in the selected turn", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "Main" });
  const planned = await f.service.command({
    type: "task.plan",
    title: "Task",
    notes: "Original",
    doneWhen: ["Evidence"],
    inheritCwd: false,
  });
  const started = await f.service.command({
    type: "task.start",
    taskId: planned.tasks[0].id,
    consent: false,
  });
  const task = started.tasks[0];
  const requests = await readTaskRequests(f.directory, task.agentId!);
  const events = [
    {
      seq: 1,
      turnId: "selected",
      item: {
        type: "user_message",
        messageId: requests[0].messageId,
        text: requests[0].sentPrompt,
      },
    },
  ];
  const source = {
    snapshot: async () => ({ agent: {}, upperBound: 1, epoch: "fixed", requests }),
    page: async () => events,
  };
  const result = await exportTrace(
    source,
    { agentId: task.agentId!, turnId: "selected", format: "json" },
    [],
  );
  expect(JSON.parse(result.content).requests).toMatchObject([
    { original: { notes: "Original" }, sentPrompt: f.calls[0].text, turnId: "selected" },
  ]);
  const unmatched = await exportTrace(
    {
      ...source,
      page: async () => [{ ...events[0], item: { ...events[0].item, text: "Different message" } }],
    },
    { agentId: task.agentId!, format: "json" },
    [],
  );
  expect(JSON.parse(unmatched.content).requests).toEqual([]);
  await writeFile(f.file, "corrupt");
  await expect(readTaskRequests(f.directory, task.agentId!)).rejects.toThrow();
});
