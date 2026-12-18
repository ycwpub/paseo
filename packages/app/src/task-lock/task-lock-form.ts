import {
  DEFAULT_TASK_LOCK_SERVER,
  DEFAULT_TASK_LOCK_TTL_SECONDS,
  MAX_TASK_LOCK_TTL_SECONDS,
  TASK_LOCK_KEY_MAX_LENGTH,
  normalizeTaskLockServer,
  type TaskLockConfig,
} from "@getpaseo/protocol/task-lock";

export interface TaskLockFormValue {
  enabled: boolean;
  server: string;
  key: string;
  ttlSeconds: string;
}

export function defaultTaskLockFormValue(): TaskLockFormValue {
  return {
    enabled: false,
    server: DEFAULT_TASK_LOCK_SERVER,
    key: "",
    ttlSeconds: String(DEFAULT_TASK_LOCK_TTL_SECONDS),
  };
}

export function taskLockFormValueFromConfig(
  config: TaskLockConfig | null | undefined,
): TaskLockFormValue {
  if (!config) {
    return defaultTaskLockFormValue();
  }
  return {
    enabled: config.enabled,
    server: config.server || DEFAULT_TASK_LOCK_SERVER,
    key: config.key ?? "",
    ttlSeconds: String(config.ttlSeconds ?? DEFAULT_TASK_LOCK_TTL_SECONDS),
  };
}

export function buildTaskLockConfigFromForm(form: TaskLockFormValue): TaskLockConfig | null {
  if (!form.enabled) {
    return null;
  }
  const server = form.server.trim();
  if (!server) {
    throw new Error("请输入任务锁服务地址（local 或 ip:port / URL）");
  }
  normalizeTaskLockServer(server);
  const key = form.key.trim();
  if (!key) {
    throw new Error("请输入任务锁限流 Key");
  }
  if (key.length > TASK_LOCK_KEY_MAX_LENGTH) {
    throw new Error(`任务锁限流 Key 不能超过 ${TASK_LOCK_KEY_MAX_LENGTH} 个字符`);
  }
  const ttlSeconds = Number(form.ttlSeconds.trim());
  if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0 || ttlSeconds > MAX_TASK_LOCK_TTL_SECONDS) {
    throw new Error(`任务锁过期时间必须是 1 到 ${MAX_TASK_LOCK_TTL_SECONDS} 的整数秒`);
  }
  return { enabled: true, server, key, ttlSeconds };
}
