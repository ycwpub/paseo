import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  LarkUserAccountSchema,
  LarkUserModeInputSchema,
  LarkUserModeSchema,
  LarkUserTaskSchema,
  type LarkUserAccount,
  type LarkUserModeInput,
  type LarkUserTask,
} from "@getpaseo/protocol/channel/lark/user-identity";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../../../private-files.js";
import type { LarkAvatarAccount, LarkUserCredentials } from "./types.js";
import { LarkUserError } from "./errors.js";
import { preconvertPersonalMessageContent } from "./protocol/proto.js";

const CredentialsSchema = z.object({
  region: z.enum(["feishu", "lark"]),
  cookies: z.record(z.string(), z.string()),
  savedAt: z.number(),
  deviceId: z.string(),
  appKey: z.string(),
  userId: z.string().regex(/^\d+$/u),
  csrfToken: z.string(),
  webAppId: z.string(),
});
const StoreSchema = z.object({
  version: z.literal(1),
  accounts: z.array(LarkUserAccountSchema),
  credentials: z.record(z.string(), CredentialsSchema),
  modes: z.array(LarkUserModeSchema),
  tasks: z.array(LarkUserTaskSchema.extend({ hidden: z.boolean().optional() })),
  cursors: z.record(z.string(), z.number()),
  commandStartTimes: z
    .record(
      z.string(),
      z.object({ version: z.number(), startedAt: z.number().nonnegative().optional() }),
    )
    .default({}),
  commandEchoes: z
    .array(
      z.object({ accountId: z.string(), requestId: z.string(), messageId: z.string().optional() }),
    )
    .default([]),
});
type State = z.infer<typeof StoreSchema>;
export class LarkUserStore {
  readonly filePath: string;
  private state: State = {
    version: 1,
    accounts: [],
    credentials: {},
    modes: [],
    tasks: [],
    cursors: {},
    commandStartTimes: {},
    commandEchoes: [],
  };
  private tail: Promise<unknown> = Promise.resolve();
  private echoIds = new Set<string>();
  private rebuildEchoIndex() {
    this.echoIds.clear();
    for (const echo of this.state.commandEchoes) {
      this.echoIds.add(`${echo.accountId}:cid:${echo.requestId}`);
      if (echo.messageId) this.echoIds.add(`${echo.accountId}:message:${echo.messageId}`);
    }
    for (const task of this.state.tasks) {
      if (task.delivery?.messageId)
        this.echoIds.add(`${task.accountId}:message:${task.delivery.messageId}`);
      if (task.delivery?.requestId)
        this.echoIds.add(`${task.accountId}:cid:${task.delivery.requestId}`);
    }
  }
  isEcho(accountId: string, messageId: string, cid: string) {
    return (
      this.echoIds.has(`${accountId}:message:${messageId}`) ||
      (!!cid && this.echoIds.has(`${accountId}:cid:${cid}`))
    );
  }
  async recordCommandEcho(accountId: string, requestId: string, messageId?: string) {
    await this.change((state) => {
      state.commandEchoes = state.commandEchoes.filter(
        (echo) => echo.accountId !== accountId || echo.requestId !== requestId,
      );
      state.commandEchoes.push({ accountId, requestId, ...(messageId ? { messageId } : {}) });
    });
  }
  protectedAgent(agentId: string) {
    return this.state.tasks.some(
      (t) => t.agentId === agentId && !["sent", "discarded", "skipped"].includes(t.status),
    );
  }
  constructor(home: string) {
    this.filePath = path.join(home, "channels", "lark-user-identity", "private-state.json");
  }
  /** CLI reads must not run daemon recovery or rewrite account/task state. */
  async loadReadOnly(): Promise<void> {
    this.state = StoreSchema.parse(JSON.parse(await readFile(this.filePath, "utf8")));
    this.rebuildEchoIndex();
  }
  async initialize() {
    try {
      await ensurePrivateFileAsync(this.filePath);
      this.state = StoreSchema.parse(JSON.parse(await readFile(this.filePath, "utf8")));
      await this.change((state) => {
        for (const account of state.accounts)
          if (state.credentials[account.id]) account.state = "idle";
        for (const task of state.tasks) {
          task.message.raw = preconvertPersonalMessageContent(
            task.message.raw,
            task.message.content,
          );
          if (task.status === "sending") {
            task.status = "unknown";
            task.error = "发送期间服务退出，请在飞书核对结果；不会自动重发。";
          } else if (task.status === "running") {
            task.status = "failed";
            task.error = "Agent 运行被服务退出中断，可手动重试。";
          }
        }
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  private change<T>(operation: (state: State) => T): Promise<T> {
    const previous = this.tail;
    const result = (async () => {
      await previous;
      const next = structuredClone(this.state);
      const value = operation(next);
      const validated = StoreSchema.parse(next);
      await writePrivateFileAtomic(this.filePath, JSON.stringify(validated));
      this.state = validated;
      this.rebuildEchoIndex();
      return structuredClone(value);
    })();
    this.tail = result.catch(() => undefined);
    return result;
  }
  snapshot() {
    return structuredClone({ accounts: this.state.accounts, modes: this.state.modes });
  }
  account(id: string) {
    return structuredClone(this.state.accounts.find((account) => account.id === id));
  }
  credentials(id: string): LarkUserCredentials | undefined {
    return structuredClone(this.state.credentials[id]);
  }
  mode(id: string) {
    return structuredClone(this.state.modes.find((mode) => mode.id === id));
  }
  tasks(modeId?: string, limit = 100) {
    return structuredClone(
      this.state.tasks
        .filter((task) => !task.hidden && (!modeId || task.modeId === modeId))
        .slice(-limit)
        .toReversed(),
    );
  }
  task(id: string) {
    return structuredClone(this.state.tasks.find((task) => task.id === id && !task.hidden));
  }
  cursor(accountId: string) {
    return this.state.cursors[accountId] ?? 0;
  }
  async setCursor(accountId: string, value: number, version: number) {
    await this.change((state) => {
      if (state.accounts.find((a) => a.id === accountId)?.version === version)
        state.cursors[accountId] = value;
    });
  }
  async ensureCommandStartTime(accountId: string, version: number, startedAt: number) {
    return this.change((state) => {
      if (state.accounts.find((account) => account.id === accountId)?.version !== version)
        throw new LarkUserError("个人账号凭证已变化，请重新连接。");
      const current = state.commandStartTimes[accountId];
      if (current?.version === version && current.startedAt !== undefined) return current.startedAt;
      // Legacy cursors already completed a sync; keep its overlap closed to old commands.
      if (!current) startedAt = state.cursors[accountId] || startedAt;
      state.commandStartTimes[accountId] = { version, startedAt };
      return startedAt;
    });
  }
  async connect(input: {
    credentials: LarkUserCredentials;
    account: LarkAvatarAccount;
  }): Promise<LarkUserAccount> {
    return this.change((state) => {
      const id = `personal-${createHash("sha256").update(`${input.credentials.region}:${input.account.userId}`).digest("hex").slice(0, 24)}`;
      const existing = state.accounts.find((account) => account.id === id);
      const account = LarkUserAccountSchema.parse({
        ...input.account,
        id,
        region: input.credentials.region,
        version: (existing?.version ?? 0) + 1,
        state: "idle",
        error: null,
        updatedAt: new Date().toISOString(),
      });
      state.accounts = state.accounts.filter((a) => a.id !== id).concat(account);
      state.credentials[id] = CredentialsSchema.parse(input.credentials);
      state.commandStartTimes[id] = { version: account.version };
      // A new login is explicit; previously enabled modes remain paused until re-enabled.
      for (const mode of state.modes) if (mode.accountId === id) mode.enabled = false;
      return account;
    });
  }
  async disconnect(id: string) {
    await this.change((state) => {
      const account = state.accounts.find((a) => a.id === id);
      if (!account) throw new LarkUserError("个人账号不存在");
      account.version++;
      account.state = "disconnected";
      account.error = null;
      account.updatedAt = new Date().toISOString();
      delete state.credentials[id];
      for (const mode of state.modes) if (mode.accountId === id) mode.enabled = false;
    });
  }
  async setStatus(
    id: string,
    version: number,
    status: LarkUserAccount["state"],
    error: string | null = null,
  ) {
    await this.change((state) => {
      const account = state.accounts.find((a) => a.id === id && a.version === version);
      if (!account) return;
      account.state = status;
      account.error = error;
      account.updatedAt = new Date().toISOString();
    });
  }
  async setSyncError(id: string, version: number, error: string | null) {
    await this.change((state) => {
      const account = state.accounts.find((a) => a.id === id && a.version === version);
      if (!account || account.state !== "connected") return;
      account.error = error;
      account.updatedAt = new Date().toISOString();
    });
  }
  async saveMode(input: LarkUserModeInput, id?: string) {
    const parsed = LarkUserModeInputSchema.parse(input);
    return this.change((state) => {
      const previous = id ? state.modes.find((mode) => mode.id === id) : undefined;
      if (id && !previous) throw new LarkUserError("用户身份替身不存在");
      const account = state.accounts.find((a) => a.id === parsed.accountId);
      if (!account) throw new LarkUserError("请选择个人账号");
      if (parsed.enabled && (!state.credentials[account.id] || account.state === "expired"))
        throw new LarkUserError("请先登录该个人账号");
      const now = new Date().toISOString();
      const mode = LarkUserModeSchema.parse({
        ...parsed,
        id: previous?.id ?? randomUUID(),
        revision: (previous?.revision ?? 0) + 1,
        createdAt: previous?.createdAt ?? now,
        updatedAt: now,
      });
      state.modes = state.modes.filter((m) => m.id !== mode.id).concat(mode);
      return mode;
    });
  }
  async setEnabled(id: string, enabled: boolean) {
    const mode = this.mode(id);
    if (!mode) throw new LarkUserError("用户身份替身不存在");
    const {
      id: _id,
      revision: _revision,
      createdAt: _created,
      updatedAt: _updated,
      ...input
    } = mode;
    return this.saveMode({ ...input, enabled }, id);
  }
  async deleteMode(id: string) {
    await this.change((state) => {
      state.modes = state.modes.filter((mode) => mode.id !== id);
    });
  }
  async admit(task: LarkUserTask): Promise<boolean> {
    return this.change((state) => {
      if (state.tasks.some((t) => t.id === task.id)) return false;
      state.tasks.push(LarkUserTaskSchema.parse(task));
      return true;
    });
  }
  async updateTask(
    id: string,
    update: Partial<Pick<LarkUserTask, "status" | "draft" | "error" | "agentId" | "delivery">>,
  ) {
    return this.change((state) => {
      const task = state.tasks.find((t) => t.id === id && !t.hidden);
      if (!task) throw new Error("个人替身任务不存在");
      Object.assign(task, update, { updatedAt: new Date().toISOString() });
      return task;
    });
  }
  async updateMessage(id: string, message: LarkUserTask["message"]) {
    await this.change((state) => {
      const task = state.tasks.find((t) => t.id === id);
      if (!task) throw new LarkUserError("个人替身任务不存在");
      task.message = message;
    });
  }
  async saveDraft(id: string, body: string) {
    return this.change((state) => {
      const task = state.tasks.find((t) => t.id === id && !t.hidden);
      if (!task || task.status !== "review" || task.delivery)
        throw new LarkUserError("仅未发送的待审核任务可编辑草稿。");
      task.draft = body;
      task.updatedAt = new Date().toISOString();
    });
  }
  async claimTask(id: string) {
    return this.change((state) => {
      const task = state.tasks.find((t) => t.id === id && !t.hidden);
      if (!task || task.status !== "pending") return false;
      task.status = "running";
      task.error = null;
      return true;
    });
  }
  async manageTasks(
    modeId: string,
    ids: string[],
    operation: "pause" | "resume" | "retry" | "delete",
  ) {
    return this.change((state) => {
      const tasks = [...new Set(ids)].map((id) =>
        state.tasks.find((t) => t.id === id && !t.hidden),
      );
      if (tasks.some((t) => !t || t.modeId !== modeId))
        throw new LarkUserError("所选任务不属于当前替身。");
      const changed: string[] = [];
      for (const task of tasks) {
        if (!task) continue;
        if (operation === "delete") {
          if (task.status === "sending") continue;
          task.hidden = true;
        } else if (operation === "pause" && task.status === "pending") task.status = "paused";
        else if (
          (operation === "resume" && task.status === "paused") ||
          (operation === "retry" && task.status === "failed" && !task.delivery)
        ) {
          task.status = "pending";
          task.error = null;
        } else continue;
        task.updatedAt = new Date().toISOString();
        changed.push(task.id);
      }
      return changed;
    });
  }
}
