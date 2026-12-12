import { expect, test } from "vitest";
import { createWorkbenchCommand, parseWorkbenchInput } from "./workbench.js";

test("workbench input validates JSON and rejects mutually exclusive sources before connecting", async () => {
  expect(await parseWorkbenchInput('{"title":"任务"}')).toEqual({ title: "任务" });
  await expect(parseWorkbenchInput("broken")).rejects.toThrow("JSON");
  await expect(parseWorkbenchInput('{"a":1}', "/unused")).rejects.toThrow("只能");
  expect(createWorkbenchCommand().registeredArguments[0]?.name()).toBe("method");
});
