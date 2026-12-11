import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { WecomAutomationTaskSchema, WecomAutomationLogSchema } from "@getpaseo/protocol/messages";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../../private-files.js";

const identifier = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9_-]+$/);
const StateSchema = z.object({
  version: z.literal(1),
  legacy: z.boolean(),
  botKeys: z.array(identifier).max(100),
  applications: z.record(identifier, identifier),
  tasks: z.array(WecomAutomationTaskSchema).max(500),
  logs: z.array(WecomAutomationLogSchema).max(2000),
  revisions: z.record(identifier, identifier),
});
export class WecomManagementStore {
  readonly file: string;
  state: z.infer<typeof StateSchema> = {
    version: 1,
    legacy: true,
    botKeys: [],
    applications: {},
    tasks: [],
    logs: [],
    revisions: {},
  };
  private initialization?: Promise<void>;
  private writes = Promise.resolve();
  constructor(home: string) {
    this.file = path.join(home, "channels", "wecom", "management.json");
  }
  initialize(): Promise<void> {
    return (this.initialization ??= this.load());
  }
  private async load(): Promise<void> {
    try {
      await ensurePrivateFileAsync(this.file);
      this.state = StateSchema.parse(JSON.parse(await readFile(this.file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new Error("wecom_management_state_invalid", { cause: error });
    }
    for (const log of this.state.logs)
      if (log.status === "running") {
        log.status = "cancelled";
        log.error = "wecom_execution_interrupted";
        log.updatedAt = Date.now();
      }
    await this.save();
  }
  save(): Promise<void> {
    const snapshot = JSON.stringify(StateSchema.parse(this.state));
    const pending = this.writes.then(() => writePrivateFileAtomic(this.file, snapshot));
    this.writes = pending.catch(() => {});
    return pending;
  }
  async flush(): Promise<void> {
    await this.writes;
  }
}
