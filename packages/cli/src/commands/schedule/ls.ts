import type { Command } from "commander";
import { isHumanOutput, type ListResult } from "../../output/index.js";
import type { DaemonTarget } from "../../utils/daemon-target.js";
import type { ScheduleDaemonClient } from "./types.js";
import { scheduleSchema } from "./schema.js";
import {
  connectScheduleClient,
  toScheduleCommandError,
  toScheduleRow,
  type ScheduleCommandOptions,
  type ScheduleRow,
} from "./shared.js";

export interface ScheduleListCommandOptions extends ScheduleCommandOptions {
  all?: boolean;
}

export interface ScheduleListDependencies {
  connect(target: DaemonTarget): Promise<{
    client: Pick<ScheduleDaemonClient, "scheduleList" | "close">;
    host: string;
  }>;
  writeHint(message: string): void;
}

const scheduleListDependencies: ScheduleListDependencies = {
  connect: connectScheduleClient,
  writeHint: (message) => console.error(message),
};

export async function runLsCommand(
  options: ScheduleListCommandOptions,
  _command: Command,
  dependencies: ScheduleListDependencies = scheduleListDependencies,
): Promise<ListResult<ScheduleRow>> {
  const { client } = await dependencies.connect(options.daemonTarget);
  try {
    const payload = await client.scheduleList();
    if (payload.error) {
      throw new Error(payload.error);
    }
    const visible = options.all
      ? payload.schedules
      : payload.schedules.filter(
          (schedule) => schedule.target.type === "new-agent" || schedule.target.type === "bash",
        );
    const hiddenCount = payload.schedules.length - visible.length;
    if (hiddenCount > 0 && isHumanOutput(options)) {
      dependencies.writeHint(
        `Schedules targeting existing agents: ${hiddenCount} hidden. Use --all to include them.`,
      );
    }
    return {
      type: "list",
      data: visible.map(toScheduleRow),
      schema: scheduleSchema,
    };
  } catch (error) {
    throw toScheduleCommandError("SCHEDULE_LIST_FAILED", "list schedules", error);
  } finally {
    await client.close().catch(() => {});
  }
}
