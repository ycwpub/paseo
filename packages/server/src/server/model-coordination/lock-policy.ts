/** 模型任务并发锁令牌的获取、续期与过期策略。 */
export const MODEL_LOCK_TTL_MS = 70_000;
export const MODEL_LOCK_RENEW_INTERVAL_MS = 20_000;
export const MODEL_LOCK_ATTEMPT_TIMEOUT_MS = 60_000;
export const MODEL_LOCK_RETRY_INTERVAL_MS = 60_000;
/** 单模型或多模型候选轮询最多尝试的轮数，避免任务无限等待。 */
export const MODEL_LOCK_MAX_RETRY_ROUNDS = 5;
/** 并发锁排队超过该时长才记录等待日志并向前端报告等锁状态。 */
export const MODEL_LOCK_WAIT_NOTICE_MS = 1_000;
