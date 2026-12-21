/** 模型任务并发锁令牌的获取、续期与过期策略。 */
export const MODEL_LOCK_TTL_MS = 70_000;
export const MODEL_LOCK_RENEW_INTERVAL_MS = 20_000;
export const MODEL_LOCK_ATTEMPT_TIMEOUT_MS = 60_000;
export const MODEL_LOCK_RETRY_INTERVAL_MS = 60_000;
