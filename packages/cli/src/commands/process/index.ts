import { Command } from "commander";
import { manageProcess, type ProcessManagementClient } from "@getpaseo/client";
import type {
  ProcessManagementAction,
  ProcessManagementResult,
  ProcessSnapshot,
} from "@getpaseo/protocol/process-management";
import { connectToDaemon, type ConnectOptions } from "../../utils/client.js";
import { addJsonAndDaemonHostOptions } from "../../utils/command-options.js";
import {
  withOutput,
  type CommandOptions,
  type OutputSchema,
  type CommandResult,
} from "../../output/index.js";

interface Client extends ProcessManagementClient {
  getLastServerInfoMessage(): { features?: { processManagement?: boolean } } | null;
  close(): Promise<void>;
}
const processSchema: OutputSchema<ProcessSnapshot> = {
  idField: "id",
  columns: [
    { header: "ID", field: "id" },
    { header: "NAME", field: (process) => process.config.name },
    { header: "STATUS", field: "status" },
    { header: "PID", field: "pid" },
    { header: "PORT", field: (process) => process.config.port },
    { header: "HEALTH", field: "healthStatus" },
    { header: "RESTARTS", field: "restartCount" },
    { header: "ERROR", field: "error" },
  ],
};
const logsSchema: OutputSchema<ProcessManagementResult> = {
  idField: () => "logs",
  columns: [{ header: "LOGS", field: "logs" }],
  renderHuman: (result) => (result.type === "single" ? (result.data.logs ?? "") : ""),
};

export function runProcessCommand(
  options: CommandOptions,
  action: Extract<ProcessManagementAction, { type: "logs" }>,
  connect?: (options: ConnectOptions) => Promise<Client>,
): Promise<CommandResult<ProcessManagementResult>>;
export function runProcessCommand(
  options: CommandOptions,
  action: Exclude<ProcessManagementAction, { type: "logs" }>,
  connect?: (options: ConnectOptions) => Promise<Client>,
): Promise<CommandResult<ProcessSnapshot>>;
export async function runProcessCommand(
  options: CommandOptions,
  action: ProcessManagementAction,
  connect: (options: ConnectOptions) => Promise<Client> = connectToDaemon,
): Promise<CommandResult<ProcessSnapshot> | CommandResult<ProcessManagementResult>> {
  const client = await connect({ target: options.daemonTarget });
  try {
    if (client.getLastServerInfoMessage()?.features?.processManagement !== true)
      throw {
        code: "DAEMON_UPDATE_REQUIRED",
        message: "Update the host to use process management.",
      };
    const result = await manageProcess(client, action);
    return action.type === "logs"
      ? { type: "single", data: result, schema: logsSchema }
      : { type: "list", data: result.processes, schema: processSchema };
  } finally {
    await client.close().catch(() => {});
  }
}
export function createProcessCommand(): Command {
  const process = new Command("process").description("Manage durable host services");
  addJsonAndDaemonHostOptions(
    process.command("ls").description("List configured processes"),
  ).action(
    withOutput<ProcessSnapshot, []>((options) => runProcessCommand(options, { type: "list" })),
  );
  for (const type of ["start", "stop", "restart"] as const)
    addJsonAndDaemonHostOptions(
      process.command(type).description(`${type} a configured process`).argument("<id>"),
    ).action(
      withOutput<ProcessSnapshot, [string]>((id, options) =>
        runProcessCommand(options, { type, id }),
      ),
    );
  addJsonAndDaemonHostOptions(
    process
      .command("logs")
      .description("Read redacted process logs")
      .argument("<id>")
      .option("--cursor <cursor>", "Continue from a log cursor")
      .option("--limit <limit>", "Maximum log page size", "200")
      .option("--stream <stream>", "all, stdout or stderr", "all")
      .option("--since <time>", "Only logs at or after an ISO time"),
  ).action(
    withOutput<ProcessManagementResult, [string]>((id, options) =>
      runProcessCommand(options, {
        type: "logs",
        id,
        cursor: options.cursor as string | undefined,
        limit: Number(options.limit),
        stream: options.stream as "all" | "stdout" | "stderr",
        since: options.since as string | undefined,
      }),
    ),
  );
  return process;
}
