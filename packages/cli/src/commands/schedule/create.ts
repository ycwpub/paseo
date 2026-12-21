import type { Command } from "commander";
import { parseResultNotificationOption } from "./result-notification-input.js";
import type { SingleResult } from "../../output/index.js";
import { scheduleSchema } from "./schema.js";
import {
  connectScheduleClient,
  parseScheduleCreateInput,
  toScheduleCommandError,
  toScheduleRow,
  type ScheduleCommandOptions,
  type ScheduleRow,
} from "./shared.js";

export interface ScheduleCreateOptions extends ScheduleCommandOptions {
  resultNotification?: string;
  type?: string;
  every?: string;
  cron?: string;
  timezone?: string;
  name?: string;
  target?: string;
  provider?: string;
  mode?: string;
  thinking?: string;
  modelScenario?: string;
  speed?: string;
  planMode?: boolean;
  assistant?: string;
  archiveOnFinish?: boolean;
  background?: boolean;
  cwd?: string;
  shell?: string;
  timeout?: string;
  maxRuns?: string;
  expiresIn?: string;
  runNow?: boolean;
}

export async function runCreateCommand(
  prompt: string,
  options: ScheduleCreateOptions,
  command: Command,
): Promise<SingleResult<ScheduleRow>> {
  const runNowSource = command.getOptionValueSource("runNow");
  const runNow = runNowSource === "cli" ? Boolean(options.runNow) : undefined;
  const archiveOnFinish =
    command.getOptionValueSource("archiveOnFinish") === "cli" ? options.archiveOnFinish : undefined;
  const background =
    command.getOptionValueSource("background") === "cli" ? options.background : undefined;
  const input = parseScheduleCreateInput({
    prompt,
    type: options.type,
    every: options.every,
    cron: options.cron,
    timezone: options.timezone,
    name: options.name,
    target: options.target,
    provider: options.provider,
    mode: options.mode,
    thinking: options.thinking,
    modelScenario: options.modelScenario,
    speed: options.speed,
    planMode: command.getOptionValueSource("planMode") === "cli" ? options.planMode : undefined,
    assistant: options.assistant,
    archiveOnFinish,
    background,
    cwd: options.cwd,
    shell: options.shell,
    timeout: options.timeout,
    host: options.host,
    daemonTarget: options.daemonTarget,
    maxRuns: options.maxRuns,
    expiresIn: options.expiresIn,
    runNow,
  });
  const { client } = await connectScheduleClient(options.daemonTarget);
  try {
    const payload = await client.scheduleCreate({
      ...input,
      ...(options.resultNotification !== undefined
        ? { resultNotification: parseResultNotificationOption(options.resultNotification) }
        : {}),
    });
    if (payload.error || !payload.schedule) {
      throw new Error(payload.error ?? "Schedule creation failed");
    }
    return {
      type: "single",
      data: toScheduleRow(payload.schedule),
      schema: scheduleSchema,
    };
  } catch (error) {
    throw toScheduleCommandError("SCHEDULE_CREATE_FAILED", "create schedule", error);
  } finally {
    await client.close().catch(() => {});
  }
}
