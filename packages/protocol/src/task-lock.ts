import { z } from "zod";

export const DEFAULT_TASK_LOCK_SERVER = "local";
export const DEFAULT_TASK_LOCK_TTL_SECONDS = 10 * 60;
export const MAX_TASK_LOCK_TTL_SECONDS = 24 * 60 * 60;
export const TASK_LOCK_SERVER_MAX_LENGTH = 2048;
export const TASK_LOCK_KEY_MAX_LENGTH = 200;

export const TaskLockConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    /**
     * 锁服务地址：`local`（当前 daemon 进程内锁）、`ip:port`，或完整的 `http(s)://` URL。
     */
    server: z
      .string()
      .trim()
      .min(1)
      .max(TASK_LOCK_SERVER_MAX_LENGTH)
      .default(DEFAULT_TASK_LOCK_SERVER),
    /** 限流 Key：相同 Key 的任务串行执行，不同 Key 可并行。 */
    key: z.string().trim().max(TASK_LOCK_KEY_MAX_LENGTH),
    /** 锁租约过期时间（秒），运行期间由持有方自动续期。 */
    ttlSeconds: z
      .number()
      .int()
      .positive()
      .max(MAX_TASK_LOCK_TTL_SECONDS)
      .default(DEFAULT_TASK_LOCK_TTL_SECONDS),
  })
  .superRefine((value, context) => {
    if (value.enabled && value.key.trim().length === 0) {
      context.addIssue({
        code: "custom",
        message: "启用任务锁时必须填写限流 Key",
        path: ["key"],
      });
    }
  });
export type TaskLockConfig = z.infer<typeof TaskLockConfigSchema>;
export type TaskLockConfigInput = z.input<typeof TaskLockConfigSchema>;

export function normalizeTaskLockConfig(
  value: TaskLockConfig | TaskLockConfigInput | null | undefined,
): TaskLockConfig | null {
  if (value == null) {
    return null;
  }
  return TaskLockConfigSchema.parse(value);
}

export function isTaskLockActive(
  value: TaskLockConfig | null | undefined,
): value is TaskLockConfig {
  return Boolean(value?.enabled && value.key.trim().length > 0);
}

export function isLocalTaskLockServer(value: string): boolean {
  return value.trim().toLowerCase() === DEFAULT_TASK_LOCK_SERVER;
}

/**
 * 将用户输入的正常化为带协议前缀的锁服务 Base URL。
 * `local` 保持原样；`ip:port` 补全为 `http://ip:port`；已带协议则去掉尾部斜杠。
 */
export function normalizeTaskLockServer(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error("任务锁服务地址不能为空");
  }
  if (isLocalTaskLockServer(trimmed)) {
    return DEFAULT_TASK_LOCK_SERVER;
  }
  const withProtocol = /^https?:\/\//iu.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withProtocol);
  } catch {
    throw new Error("任务锁服务地址格式无效，请填写 ip:port 或 http(s):// 地址");
  }
  if (!parsed.hostname) {
    throw new Error("任务锁服务地址格式无效，请填写 ip:port 或 http(s):// 地址");
  }
  return withProtocol.replace(/\/+$/u, "");
}

export const TASK_LOCK_ACQUIRE_PATH = "/api/task-locks/acquire";
export const TASK_LOCK_RENEW_PATH = "/api/task-locks/renew";
export const TASK_LOCK_RELEASE_PATH = "/api/task-locks/release";
export const TASK_LOCK_CANCEL_PATH = "/api/task-locks/cancel";
export const TASK_LOCKS_PATH = "/api/task-locks";
