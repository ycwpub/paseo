import { Command } from "commander";
import { beforeEach, expect, it, vi } from "vitest";
import { createAgentCommand } from "./index.js";
const f = vi.hoisted(() => ({
  config: { enabled: false, inactivityMs: 120000, checkIntervalMs: 1000 },
  configure: vi.fn(async (config: unknown) => ({ config })),
  connect: vi.fn(),
}));
vi.mock("../../utils/client.js", () => ({
  getDaemonHost: () => "test",
  connectToDaemon: f.connect,
}));
beforeEach(() => {
  f.connect.mockResolvedValue({
    getRunLivenessConfig: async () => ({ config: f.config }),
    configureRunLiveness: f.configure,
    close: async () => {},
  });
  f.connect.mockClear();
  f.configure.mockClear();
});
it("R1 CLI liveness command configures exact threshold and returns JSON", async () => {
  const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  try {
    const root = new Command().addCommand(createAgentCommand()).exitOverride();
    await root.parseAsync([
      "node",
      "paseo",
      "agent",
      "liveness",
      "--enable",
      "--inactivity-ms",
      "4321",
      "--json",
    ]);
    expect(f.configure).toHaveBeenCalledWith({ ...f.config, enabled: true, inactivityMs: 4321 });
    const text = output.mock.calls.map(([value]) => String(value)).join("");
    expect(JSON.parse(text)).toMatchObject({ enabled: true, inactivityMs: 4321 });
  } finally {
    output.mockRestore();
  }
});
it("R1 CLI rejects invalid thresholds before connecting or writing", async () => {
  const agent = createAgentCommand();
  for (const command of agent.commands) command.exitOverride();
  const root = new Command().addCommand(agent).exitOverride();
  await expect(
    root.parseAsync(["node", "paseo", "agent", "liveness", "--inactivity-ms", "0"]),
  ).rejects.toThrow(/positive/);
  expect(f.connect).not.toHaveBeenCalled();
});
