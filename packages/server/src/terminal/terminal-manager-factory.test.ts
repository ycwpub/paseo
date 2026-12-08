import { expect, it, vi } from "vitest";
import { createConfiguredTerminalManager } from "./terminal-manager-factory.js";

const fixture = vi.hoisted(() => ({
  owner: { shutdown: vi.fn(async () => {}) },
  create: vi.fn(),
}));
vi.mock("./worker-terminal-manager.js", () => ({
  createWorkerTerminalManager: fixture.create,
}));

it("native shutdown factory preserves the awaitable worker owner and activity wiring", async () => {
  fixture.create.mockReturnValue(fixture.owner);
  const getTerminalActivityUrl = () => "http://127.0.0.1:12345/api/terminal-activity";
  const owner = createConfiguredTerminalManager({ getTerminalActivityUrl });
  expect(owner).toBe(fixture.owner);
  expect(fixture.create).toHaveBeenCalledWith({ getTerminalActivityUrl });
  await owner.shutdown();
  expect(fixture.owner.shutdown).toHaveBeenCalledOnce();
});
