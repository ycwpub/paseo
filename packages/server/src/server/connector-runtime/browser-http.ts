import { createHash } from "node:crypto";
import express, { type Request, type Router } from "express";
import {
  BrowserBatchSchema,
  BrowserReceiptSchema,
  type BrowserBatch,
  type BrowserReceipt,
  BrowserPairingStartSchema,
  BrowserPairingProofSchema,
  BrowserPairingConfirmSchema,
  BrowserPairingChallengeSchema,
  BrowserPairingResultSchema,
} from "@getpaseo/protocol/connector-runtime";
import type { z } from "zod";
import { InboxContextSchema, type InboxContext } from "@getpaseo/protocol/personal-inbox";
import type { DaemonDatabase } from "../database/index.js";
import type { ConnectorServiceOptions } from "./connector-service.js";

export function validateBrowserBatch(input: unknown): BrowserBatch {
  const batch = BrowserBatchSchema.parse(input);
  if (new Set(batch.drafts.map((draft) => draft.id)).size !== batch.drafts.length)
    throw new Error("Duplicate draft identifiers");
  if (
    batch.drafts.reduce(
      (n, draft) =>
        n +
        [
          ...draft.quote,
          ...draft.note,
          ...(draft.annotation?.text ?? ""),
          ...(draft.annotations ?? []).map((annotation) => annotation.text).join(""),
        ].length,
      0,
    ) > 16000
  )
    throw new Error("Batch text exceeds 16000 code points");
  if (batch.drafts.filter((draft) => draft.screenshot).length > 4)
    throw new Error("Batch exceeds four screenshots");
  for (const draft of batch.drafts) {
    const url = new URL(draft.url);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error("Source URLs must be credential-free HTTP URLs without query or fragment");
    if (draft.screenshot) {
      const { data, mediaType } = draft.screenshot;
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4)
        throw new Error("Invalid screenshot encoding");
      const bytes = Buffer.from(data, "base64");
      if (
        bytes.length > 1_000_000 ||
        !(mediaType === "image/png"
          ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
          : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
      )
        throw new Error("Invalid screenshot format or size");
    }
  }
  return batch;
}

export class BrowserCaptureService {
  private readonly pending = new Map<string, Promise<BrowserReceipt>>();
  constructor(
    private readonly options: {
      db: DaemonDatabase;
      inbox: ConnectorServiceOptions["inbox"];
      authorize: (context: InboxContext) => boolean;
      now: () => number;
    },
  ) {}
  submit(
    input: InboxContext,
    value: unknown,
    isAuthorized: () => boolean = () => true,
  ): Promise<BrowserReceipt> {
    const context = InboxContextSchema.parse(input),
      batch = validateBrowserBatch(value);
    const fingerprint = createHash("sha256").update(JSON.stringify(batch)).digest("hex");
    const assertAuthorized = () => {
      if (!isAuthorized() || !this.options.authorize(context))
        throw new Error("Source access was revoked");
    };
    const key = JSON.stringify([context.ownerId, context.scopeId]);
    const previous = this.pending.get(key);
    const task = (previous ? previous.catch(() => {}) : Promise.resolve()).then(async () => {
      assertAuthorized();
      const row = this.options.db.read((sql) =>
        sql.get<{ fingerprint: string; data: string }>(
          "SELECT fingerprint,data FROM connector_runtime_browser_receipts WHERE owner=? AND scope=? AND id=?",
          context.ownerId,
          context.scopeId,
          batch.batchId,
        ),
      );
      if (row) {
        if (row.fingerprint !== fingerprint) throw new Error("Batch identifier collision");
        return BrowserReceiptSchema.parse(JSON.parse(row.data));
      }
      const source = { ...context, kind: "browser", account: "paired-browser" };
      await this.options.inbox.ingestAuthorizedBatch(
        {
          ...source,
          expectedCursor: this.options.inbox.getCursor(source),
          cursor: batch.batchId,
          events: batch.drafts.map((draft) => ({
            source: {
              kind: source.kind,
              account: source.account,
              item: `${batch.batchId}:${draft.id}`,
            },
            version: fingerprint,
            changedAt: draft.createdAt,
            sourceUrl: draft.url,
            body: `${draft.title}\n${draft.quote}\n${draft.note}`,
            raw: JSON.parse(JSON.stringify(draft)),
            attachments: draft.screenshot
              ? [
                  {
                    id: draft.id,
                    name: `capture.${draft.screenshot.mediaType === "image/png" ? "png" : "jpg"}`,
                    mediaType: draft.screenshot.mediaType,
                    url: `data:${draft.screenshot.mediaType};base64,${draft.screenshot.data}`,
                  },
                ]
              : [],
          })),
        },
        () => {
          assertAuthorized();
        },
      );
      if (!this.options.authorize(context)) throw new Error("Source access was revoked");
      const receipt: BrowserReceipt = {
        batchId: batch.batchId,
        status: "committed",
        draftIds: batch.drafts.map((draft) => draft.id),
        committedAt: this.options.now(),
      };
      return this.options.db.write((sql) => {
        assertAuthorized();
        sql.run(
          "INSERT INTO connector_runtime_browser_receipts VALUES (?,?,?,?,?) ON CONFLICT(owner,scope,id) DO NOTHING",
          context.ownerId,
          context.scopeId,
          batch.batchId,
          fingerprint,
          JSON.stringify(receipt),
        );
        const committed = sql.get<{ fingerprint: string; data: string }>(
          "SELECT fingerprint,data FROM connector_runtime_browser_receipts WHERE owner=? AND scope=? AND id=?",
          context.ownerId,
          context.scopeId,
          batch.batchId,
        )!;
        if (committed.fingerprint !== fingerprint) throw new Error("Batch identifier collision");
        return BrowserReceiptSchema.parse(JSON.parse(committed.data));
      });
    });
    this.pending.set(key, task);
    void task
      .finally(() => {
        if (this.pending.get(key) === task) this.pending.delete(key);
      })
      .catch(() => {});
    return task;
  }
}

/** Delegates to the parent's existing authorization scheme; never creates a token or auth store. */
export interface BrowserPairingPort {
  start(request: Request, input: z.infer<typeof BrowserPairingStartSchema>): Promise<unknown>;
  poll(request: Request, input: z.infer<typeof BrowserPairingProofSchema>): Promise<unknown>;
  confirm(request: Request, input: z.infer<typeof BrowserPairingConfirmSchema>): Promise<unknown>;
}

/** Mount on the parent's local HTTP listener; this module never creates a listener or token. */
export function createConnectorHttpRouter(options: {
  captures: BrowserCaptureService;
  authenticate: (request: Request) => InboxContext | null | Promise<InboxContext | null>;
  isAuthorized: (request: Request, identity: InboxContext) => boolean;
  allowedOrigins: readonly string[];
  pairing?: BrowserPairingPort;
}): Router {
  const router = express.Router();
  router.use("/api/connector-runtime/browser", (req, res, next) => {
    const origin = req.header("origin");
    if (origin && !options.allowedOrigins.includes(origin)) {
      res.status(403).json({ error: "Extension origin is not paired" });
      return;
    }
    if (origin) {
      res.header("Access-Control-Allow-Origin", origin);
      res.header("Vary", "Origin");
    }
    if (req.method === "OPTIONS") {
      res.header("Access-Control-Allow-Headers", "authorization,content-type");
      res.header("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
      res.sendStatus(204);
      return;
    }
    next();
  });
  for (const action of ["start", "poll", "confirm"] as const) {
    router.post(
      `/api/connector-runtime/browser/pairing/${action}`,
      express.json({ limit: "16kb" }),
      (req, res) => {
        void (async () => {
          if (!options.pairing) {
            res.status(501).json({ error: "Parent QR pairing is not configured" });
            return;
          }
          let input;
          try {
            const schemas = {
              start: BrowserPairingStartSchema,
              poll: BrowserPairingProofSchema,
              confirm: BrowserPairingConfirmSchema,
            };
            input = schemas[action].parse(req.body);
          } catch {
            res.status(400).json({ error: "Invalid parent pairing request" });
            return;
          }
          try {
            let result: unknown;
            if (action === "start")
              result = await options.pairing.start(
                req,
                input as z.infer<typeof BrowserPairingStartSchema>,
              );
            else if (action === "poll")
              result = await options.pairing.poll(
                req,
                input as z.infer<typeof BrowserPairingProofSchema>,
              );
            else
              result = await options.pairing.confirm(
                req,
                input as z.infer<typeof BrowserPairingConfirmSchema>,
              );
            const validated = (
              action === "start" ? BrowserPairingChallengeSchema : BrowserPairingResultSchema
            ).parse(result);
            if (action === "start") {
              const challenge = validated as z.infer<typeof BrowserPairingChallengeSchema>;
              const url = new URL(challenge.authorizationUrl);
              if (
                !["http:", "https:"].includes(url.protocol) ||
                url.username ||
                url.password ||
                decodeURIComponent(url.href).includes(challenge.secret) ||
                challenge.expiresAt <= Date.now()
              )
                throw new Error("Invalid parent challenge");
            }
            res.header("Cache-Control", "no-store").json(validated);
          } catch {
            res.status(503).json({ error: "Parent pairing failed; challenge retained" });
          }
        })().catch(() => {
          if (!res.headersSent) res.status(503).json({ error: "Parent pairing unavailable" });
        });
      },
    );
  }
  router.use("/api/connector-runtime/browser", (req, res, next) => {
    void (async () => {
      try {
        const identity = await options.authenticate(req);
        if (!identity || !req.header("authorization")) {
          res.status(401).json({ error: "Parent authentication required" });
          return;
        }
        if (!options.isAuthorized(req, identity)) {
          res.status(403).json({ error: "Source access was revoked" });
          return;
        }
        res.locals.connectorIdentity = InboxContextSchema.parse(identity);
        next();
      } catch (error) {
        next(error);
      }
    })();
  });
  router.get("/api/connector-runtime/browser/identity", (_req, res) =>
    res.json({ ...res.locals.connectorIdentity, capability: "connector_browser_v1" }),
  );
  router.post(
    "/api/connector-runtime/browser/batches",
    express.json({ limit: "6mb" }),
    (req, res, next) => {
      void (async () => {
        try {
          res.json(
            await options.captures.submit(
              res.locals.connectorIdentity as InboxContext,
              req.body,
              () => options.isAuthorized(req, res.locals.connectorIdentity as InboxContext),
            ),
          );
        } catch (error) {
          next(error);
        }
      })();
    },
  );
  router.use(
    (
      error: Error & { type?: string },
      _req: Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      const invalid =
        error.name === "ZodError" ||
        /Batch|draft|screenshot|Source URLs/.test(error.message) ||
        error.type === "entity.too.large" ||
        error.type === "entity.parse.failed";
      let status = 503;
      if (invalid) status = 400;
      if (/collision/.test(error.message)) status = 409;
      if (/revoked/.test(error.message)) status = 403;
      res.status(status).json({ error: error.message });
    },
  );
  return router;
}
