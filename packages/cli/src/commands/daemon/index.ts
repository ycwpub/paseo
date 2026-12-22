import { Command } from "commander";
import { startCommand, daemonRunCommand } from "./start.js";
import { daemonStatusCommand } from "./status.js";
import { daemonStopCommand } from "./stop.js";
import { daemonRestartCommand } from "./restart.js";
import { runSetPasswordCommand } from "./set-password.js";
import { pairCommand } from "./pair.js";
import { daemonReloadCommand } from "./reload.js";
import { daemonRefreshCommand } from "./refresh.js";
import { daemonConfigCommand } from "./config.js";
import { runDaemonHttpsTrustCommand } from "./https-trust.js";
import { createRelayCommand } from "./relay.js";
import { createClientAccessCommand } from "./client-access.js";
import { withOutput } from "../../output/index.js";
import { addJsonOption, addLocalDaemonOptions } from "../../utils/command-options.js";

export function createDaemonCommand(): Command {
  const daemon = new Command("daemon").description("Manage the Paseo daemon");
  for (const command of [
    startCommand(),
    daemonRunCommand(),
    daemonStatusCommand(),
    daemonStopCommand(),
    daemonRestartCommand(),
    daemonReloadCommand(),
    daemonRefreshCommand(),
    pairCommand(),
    daemonConfigCommand(),
    createRelayCommand(),
    createClientAccessCommand(),
  ]) {
    daemon.addCommand(command);
  }

  addJsonOption(
    addLocalDaemonOptions(
      daemon.command("https-trust").description("Inspect the local Host HTTPS proxy CA"),
    ),
  ).action(withOutput(runDaemonHttpsTrustCommand));

  addJsonOption(
    addLocalDaemonOptions(
      daemon
        .command("set-password")
        .description("Set, change, or remove the daemon password")
        .option("--remove", "Remove the daemon password"),
    ),
  ).action(withOutput(runSetPasswordCommand));
  return daemon;
}
