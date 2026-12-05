import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { createDaemonCommand } from "./index.js";
import { daemonRestartCommand } from "./restart.js";
import { daemonStatusCommand } from "./status.js";
import { daemonStopCommand } from "./stop.js";

describe("integrated daemon command surface", () => {
  it("registers persistent configuration and foreground lifecycle alongside feature commands", () => {
    const daemon = createDaemonCommand();
    expect(daemon.commands.map((command) => command.name()).sort()).toEqual(
      [
        "start",
        "run",
        "status",
        "stop",
        "restart",
        "reload",
        "pair",
        "config",
        "relay",
        "client-access",
        "https-trust",
        "set-password",
      ].sort(),
    );
    const config = daemon.commands.find((command) => command.name() === "config");
    expect(config?.commands.map((command) => command.name()).sort()).toEqual([
      "get",
      "set",
      "unset",
    ]);
  });

  it.each([
    ["restart", daemonRestartCommand],
    ["status", daemonStatusCommand],
    ["stop", daemonStopCommand],
  ] as const)(
    "reuses lifecycle target and safety options from %s",
    (_name, factory) => {
      const expected = factory();
      new Command("daemon").addCommand(expected);
      const actual = createDaemonCommand().commands.find(
        (command) => command.name() === expected.name(),
      );
      expect(actual?.helpInformation()).toBe(expected.helpInformation());
      expect(actual?.options.map((option) => option.flags)).toEqual(
        expected.options.map((option) => option.flags),
      );
    },
  );

  it("keeps password removal available without weakening local-home selection", () => {
    const password = createDaemonCommand().commands.find(
      (command) => command.name() === "set-password",
    );
    expect(password?.options.map((option) => option.flags)).toContain("--remove");
    expect(password?.options.map((option) => option.flags)).toContain("--home <path>");
  });
});
