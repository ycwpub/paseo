import { InvalidArgumentError, type Command } from "commander";
import { connectToDaemon } from "../../utils/client.js";
import { withOutput, type CommandOptions, type OutputSchema } from "../../output/index.js";
import { addJsonAndDaemonHostOptions } from "../../utils/command-options.js";

function timeout(value: string): number {
  const milliseconds = Number(value);
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 0 || milliseconds > 30_000)
    throw new InvalidArgumentError("Use integer milliseconds between 0 and 30000.");
  return milliseconds;
}
function identity(value: string): string {
  if (!value || value.length > 160)
    throw new InvalidArgumentError("Use an exact non-empty ID, at most 160 characters.");
  return value;
}
const schema: OutputSchema<{ agentId: string }> = {
  idField: "agentId",
  columns: [{ header: "AGENT", field: "agentId" }],
};
type Operation = "list" | "get" | "models" | "confirm" | "wait" | "reconcile";
const descriptions: Record<Operation, string> = {
  list: "List available recovery choices (does not start a run)",
  get: "Read an exact durable recovery operation",
  models: "Read recovery models and current policy",
  confirm: "Explicitly confirm an offered recovery choice",
  wait: "Observe an existing operation without retry or execution",
  reconcile: "Read authoritative durable state; unknown stays unknown without observed proof",
};

export function registerRecoveryCommand(agent: Command): void {
  const group = agent
    .command("recovery")
    .description("Confirmed recovery, JSON receipts and exact operation IDs");
  for (const operation of Object.keys(descriptions) as Operation[]) {
    const command = addJsonAndDaemonHostOptions(
      group
        .command(operation)
        .description(descriptions[operation])
        .argument("<agent-id>", "Exact agent ID (no prefix or name lookup)", identity),
    ).setOptionValue("json", true);
    if (operation !== "list" && operation !== "models")
      command.argument(
        "<action-id>",
        "Exact offered action ID, also the durable operation ID",
        identity,
      );
    if (operation === "wait")
      command.option(
        "--timeout-ms <milliseconds>",
        "Bounded observation, 0-30000 ms",
        timeout,
        30_000,
      );
    command.action(
      withOutput(async (...args: unknown[]) => {
        const agentId = args[0] as string;
        const actionId = args[1] as string;
        const options = args[args.length - 2] as CommandOptions & { timeoutMs?: number };
        const client = await connectToDaemon({ target: options.daemonTarget });
        const abort = new AbortController();
        const cancel = () => abort.abort(new Error("Recovery wait cancelled"));
        if (operation === "wait") {
          process.once("SIGINT", cancel);
          process.once("SIGTERM", cancel);
        }
        try {
          let data;
          switch (operation) {
            case "list":
              data = await client.listAgentRecoveryActions(agentId);
              break;
            case "get":
              data = await client.getAgentRecoveryAction(agentId, actionId);
              break;
            case "models":
              data = await client.getAgentRecoveryModels(agentId);
              break;
            case "confirm":
              data = await client.confirmAgentRecoveryAction(agentId, actionId);
              break;
            case "wait":
              data = await client.waitForAgentRecoveryAction(agentId, actionId, {
                timeoutMs: options.timeoutMs,
                signal: abort.signal,
              });
              break;
            case "reconcile":
              data = await client.reconcileAgentRecoveryAction(agentId, actionId);
              break;
          }
          if (data.error) throw new Error(data.error);
          return { type: "single" as const, data, schema };
        } finally {
          process.removeListener("SIGINT", cancel);
          process.removeListener("SIGTERM", cancel);
          await client.close();
        }
      }),
    );
  }
}
