import type { Express, Request, Response } from "express";
import { z } from "zod";
import {
  TASK_LOCK_ACQUIRE_PATH,
  TASK_LOCK_CANCEL_PATH,
  TASK_LOCK_RELEASE_PATH,
  TASK_LOCK_RENEW_PATH,
  TASK_LOCKS_PATH,
} from "@getpaseo/protocol/task-lock";
import type { TaskLockService } from "./service.js";

const TaskLockKeySchema = z.string().trim().min(1).max(200);
const PositiveTtlMsSchema = z
  .number()
  .int()
  .positive()
  .max(24 * 60 * 60 * 1000);

const AcquireRequestSchema = z.object({
  key: TaskLockKeySchema,
  ttlMs: PositiveTtlMsSchema.optional(),
  owner: z.string().max(500).nullable().optional(),
});

const RenewRequestSchema = z.object({
  key: TaskLockKeySchema,
  token: z.string().min(1),
  ttlMs: PositiveTtlMsSchema.optional(),
});

const ReleaseRequestSchema = z.object({
  key: TaskLockKeySchema,
  token: z.string().min(1),
});

const CancelRequestSchema = z.object({
  key: TaskLockKeySchema,
});

function parseBody<T>(schema: z.ZodType<T>, req: Request, res: Response): T | null {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request", details: parsed.error.issues });
    return null;
  }
  return parsed.data;
}

export function mountTaskLockRoutes(app: Express, service: TaskLockService): void {
  app.post(TASK_LOCK_ACQUIRE_PATH, (req: Request, res: Response) => {
    const body = parseBody(AcquireRequestSchema, req, res);
    if (!body) return;
    const result = service.acquire(body);
    if (!result.acquired) {
      res.status(409).json({
        acquired: false,
        error: `Task lock "${body.key}" is already held`,
        lock: result.lock,
      });
      return;
    }
    res.status(200).json({
      acquired: true,
      key: result.lock.key,
      token: result.lock.token,
      owner: result.lock.owner,
      ttlMs: result.lock.ttlMs,
      acquiredAt: result.lock.acquiredAt,
      expiresAt: result.lock.expiresAt,
    });
  });

  app.post(TASK_LOCK_RENEW_PATH, (req: Request, res: Response) => {
    const body = parseBody(RenewRequestSchema, req, res);
    if (!body) return;
    const lock = service.renew(body.key, body.token, body.ttlMs);
    if (!lock) {
      res.status(409).json({ renewed: false, error: `Task lock "${body.key}" is not held` });
      return;
    }
    res.status(200).json({
      renewed: true,
      key: lock.key,
      expiresAt: lock.expiresAt,
    });
  });

  app.post(TASK_LOCK_RELEASE_PATH, (req: Request, res: Response) => {
    const body = parseBody(ReleaseRequestSchema, req, res);
    if (!body) return;
    const released = service.release(body.key, body.token);
    res.status(200).json({ released });
  });

  app.post(TASK_LOCK_CANCEL_PATH, (req: Request, res: Response) => {
    const body = parseBody(CancelRequestSchema, req, res);
    if (!body) return;
    const cancelled = service.cancel(body.key);
    res.status(200).json({ cancelled });
  });

  app.get(TASK_LOCKS_PATH, (_req: Request, res: Response) => {
    res.status(200).json({ locks: service.list() });
  });
}
