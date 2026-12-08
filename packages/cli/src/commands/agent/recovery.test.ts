import { Command } from "commander";
import { beforeEach, expect, it, vi } from "vitest";
import { createAgentCommand } from "./index.js";

const f = vi.hoisted(() => {
  const result = {
    requestId: "receipt",
    agentId: "agent",
    operationId: "operation",
    action: null,
    restoration: null,
  };
  return {
    list: vi.fn(async () => ({ requestId: "list", agentId: "agent", actions: [] })),
    get: vi.fn(async () => result),
    models: vi.fn(async () => ({ models: [], policy: null })),
    confirm: vi.fn(async () => result),
    wait: vi.fn(async () => ({ ...result, waitOutcome: "timed_out" })),
    reconcile: vi.fn(async () => result),
    close: vi.fn(async () => {}),
    connect: vi.fn(),
  };
});
vi.mock("../../utils/client.js", () => ({
  getDaemonHost: () => "test",
  connectToDaemon: f.connect,
}));
beforeEach(() => {
  vi.clearAllMocks();
  f.connect.mockResolvedValue({
    listAgentRecoveryActions: f.list,
    getAgentRecoveryAction: f.get,
    getAgentRecoveryModels: f.models,
    confirmAgentRecoveryAction: f.confirm,
    waitForAgentRecoveryAction: f.wait,
    reconcileAgentRecoveryAction: f.reconcile,
    close: f.close,
  });
});
function root() {
  const program = new Command().addCommand(createAgentCommand()).exitOverride();
  const visit = (command: Command) => {
    command.exitOverride();
    command.commands.forEach(visit);
  };
  visit(program);
  return program;
}
it("single recovery group delegates all reads and explicit confirm with exact IDs and JSON receipts", async () => {
  const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  try {
    for (const operation of ["list", "get", "models", "confirm", "wait", "reconcile"]) {
      out.mockClear();
      const args = ["node", "paseo", "agent", "recovery", operation, "agent"];
      if (!["list", "models"].includes(operation)) args.push("operation");
      if (operation === "wait") args.push("--timeout-ms", "1234");
      args.push("--host", "tcp://localhost:9000", "--json");
      await root().parseAsync(args);
      const result = JSON.parse(out.mock.calls.map(([value]) => String(value)).join(""));
      expect(result).toBeTypeOf("object");
    }
    expect(f.connect).toHaveBeenCalledTimes(6);
    expect(f.connect).toHaveBeenLastCalledWith({ host: "tcp://localhost:9000" });
    expect(f.confirm).toHaveBeenCalledExactlyOnceWith("agent", "operation");
    expect(f.wait).toHaveBeenCalledWith(
      "agent",
      "operation",
      expect.objectContaining({ timeoutMs: 1234 }),
    );
    expect(f.close).toHaveBeenCalledTimes(6);
  } finally {
    out.mockRestore();
  }
});
it("recovery defaults to JSON and rejects timeout or missing identity before connection", async () => {
  const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  try {
    await root().parseAsync(["node", "paseo", "agent", "recovery", "get", "agent", "operation"]);
    expect(JSON.parse(out.mock.calls.map(([value]) => String(value)).join(""))).toMatchObject({
      operationId: "operation",
    });
    f.connect.mockClear();
    for (const value of ["-1", "30001", "NaN"]) {
      await expect(
        root().parseAsync([
          "node",
          "paseo",
          "agent",
          "recovery",
          "wait",
          "agent",
          "operation",
          "--timeout-ms",
          value,
        ]),
      ).rejects.toThrow();
    }
    await expect(
      root().parseAsync(["node", "paseo", "agent", "recovery", "confirm", "agent"]),
    ).rejects.toThrow();
    expect(f.connect).not.toHaveBeenCalled();
  } finally {
    out.mockRestore();
    err.mockRestore();
  }
});
it("recovery surfaces daemon error as JSON stderr and exit 1 while closing the client", async () => {
  f.get.mockRejectedValueOnce(new Error("not authorized"));
  const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const exit = vi.spyOn(process, "exit").mockImplementation(() => {
    throw new Error("exit-one");
  });
  try {
    await expect(
      root().parseAsync([
        "node",
        "paseo",
        "agent",
        "recovery",
        "get",
        "agent",
        "operation",
        "--json",
      ]),
    ).rejects.toThrow("exit-one");
    expect(JSON.parse(err.mock.calls.map(([value]) => String(value)).join(""))).toMatchObject({
      error: expect.objectContaining({ message: "not authorized" }),
    });
    expect(out).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(1);
    expect(f.close).toHaveBeenCalledOnce();
    expect(f.confirm).not.toHaveBeenCalled();
  } finally {
    out.mockRestore();
    err.mockRestore();
    exit.mockRestore();
  }
});
