import { expect, test } from "vitest";
import { fixture } from "./fixtures.js";
import { CompanionService } from "./service.js";

test("retains original task input and exact accepted prompt after dispatch cleanup and reload", async () => {
  const f = await fixture();
  await f.service.command({ type: "main.adopt", agentId: "main", name: "Main" });
  const planned = await f.service.command({
    type: "task.plan",
    title: "Original title",
    notes: "Original request",
    doneWhen: ["Verified"],
    inheritCwd: false,
  });
  const started = await f.service.command({
    type: "task.start",
    taskId: planned.tasks[0].id,
    consent: false,
  });
  const sent = f.calls[0];
  await f.service.mutate((state) => {
    delete state.tasks[0].dispatch;
    state.tasks[0].state = "review";
  });
  const recovered = await new CompanionService({ file: f.file, paseo: f.paseo }).snapshot();
  expect(recovered.tasks[0].requests).toEqual([
    expect.objectContaining({
      round: 1,
      messageId: started.tasks[0].dispatch!.key,
      original: { title: "Original title", notes: "Original request", doneWhen: ["Verified"] },
      sentPrompt: sent.text,
      acceptedAt: expect.any(String),
    }),
  ]);
});
