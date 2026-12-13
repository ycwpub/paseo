import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Logger } from "pino";
import type { SpeechToTextProvider } from "../speech/speech-provider.js";
import type { TranscriptionPort } from "../personal-media/recordings.js";
import type { SubscriptionPorts } from "../personal-media/subscriptions.js";
import type { WorkflowService } from "../workflow/service.js";
import { PersonaRpcError, unavailable, type PersonaParityRuntime } from "./runtime.js";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function configuredTranscription(options: {
  logger: Logger;
  assertAuthorized(ownerId: string): void;
  resolve(): SpeechToTextProvider | null;
  language(): string;
}): TranscriptionPort {
  return {
    async transcribe(input) {
      const lines: { sequence: number; text: string }[] = [];
      for (const { segment, ack, path } of input.segments) {
        options.assertAuthorized(input.ownerId);
        if (segment.mime !== "audio/pcm")
          throw new PersonaRpcError(
            "INVALID_INPUT",
            "Configured speech requires mono PCM16LE at the provider sample rate",
          );
        const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
        let bytes: Buffer;
        try {
          const stat = await file.stat();
          if (!stat.isFile() || stat.size > 16000000 || stat.size % 2)
            throw new Error("PCM artifact integrity failed");
          bytes = await file.readFile();
          if (createHash("sha256").update(bytes).digest("hex") !== ack.sha256)
            throw new Error("PCM artifact integrity failed");
        } finally {
          await file.close();
        }
        const provider = options.resolve();
        if (!provider) unavailable("Configured speech transcription provider");
        const session = provider.createSession({
          logger: options.logger,
          language: options.language(),
        });
        try {
          if (
            bytes.length !==
            Math.round(((segment.endMs - segment.startMs) * session.requiredSampleRate) / 1000) * 2
          )
            throw new Error("PCM sample rate or segment duration mismatch");
          let timer: ReturnType<typeof setTimeout>;
          const result = new Promise<string>((resolve, reject) => {
            timer = setTimeout(() => reject(new Error("Speech transcription timed out")), 120000);
            session.on("error", reject);
            session.on("transcript", (event) => {
              if (event.isFinal) resolve(event.transcript);
            });
          });
          try {
            await Promise.race([session.connect(), result]);
            options.assertAuthorized(input.ownerId);
            session.appendPcm16(bytes);
            session.commit();
            const text = z
              .string()
              .max(64000)
              .parse(await result);
            options.assertAuthorized(input.ownerId);
            lines.push({ sequence: segment.sequence, text });
          } finally {
            clearTimeout(timer!);
          }
        } finally {
          session.close();
        }
      }
      return { lines, speakers: [] };
    },
  };
}

export const SubscriptionToolsSchema = z
  .array(
    z.strictObject({
      name: z.string().min(1).max(100),
      connectorId: z.string().min(1).max(256),
      operation: z.enum(["search", "archive", "history", "threads", "files"]),
    }),
  )
  .max(64);
/** The catalog grants only original connector reads; recipes cannot select actions or credentials. */
export function connectorSubscriptions(options: {
  runtime(): PersonaParityRuntime;
  assertAuthorized(ownerId: string): void;
  tools: z.input<typeof SubscriptionToolsSchema>;
  workflow?: () => Pick<WorkflowService, "listScripts" | "listRuns" | "getRun"> | undefined;
}): SubscriptionPorts {
  const tools = SubscriptionToolsSchema.parse(options.tools);
  if (new Set(tools.map((t) => t.name)).size !== tools.length)
    throw new Error("Duplicate subscription tool");
  const args = z.record(z.string(), z.json());
  const pending = new Map<string, Promise<{ receiptId: string }>>();
  return {
    catalog: () => [
      ...tools.map((t) => ({ name: t.name, readonly: true, input: args })),
      ...(options.workflow
        ? [
            { name: "workflow.scripts", readonly: true, input: z.strictObject({}) },
            { name: "workflow.runs", readonly: true, input: z.strictObject({}) },
            {
              name: "workflow.run",
              readonly: true,
              input: z.strictObject({ id: z.string().min(1).max(256) }),
            },
          ]
        : []),
    ],
    async runTool(input) {
      options.assertAuthorized(input.ownerId);
      if (
        ["workflow.scripts", "workflow.runs", "workflow.run"].includes(input.tool) &&
        options.workflow
      ) {
        const schema = this.catalog().find((t) => t.name === input.tool)!.input;
        const parsed = schema.parse(input.args) as { id?: string };
        const workflow = options.workflow();
        if (!workflow) unavailable("Existing Workflow readonly service");
        let rows;
        if (input.tool === "workflow.scripts") rows = await workflow.listScripts();
        else if (input.tool === "workflow.runs") rows = await workflow.listRuns();
        else rows = [await workflow.getRun(parsed.id!)];
        options.assertAuthorized(input.ownerId);
        if (rows.length > 200)
          throw new PersonaRpcError("INVALID_INPUT", "Workflow readonly snapshot exceeds budget");
        // Recipes receive summaries only, not command environments or run inputs.
        return {
          items: rows.map((row) => {
            const value = row as unknown as Record<string, unknown>;
            return Object.fromEntries(
              [
                "id",
                "name",
                "title",
                "status",
                "createdAt",
                "startedAt",
                "finishedAt",
                "updatedAt",
                "scriptPath",
              ]
                .filter((key) => typeof value[key] === "string")
                .map((key) => [key, value[key]]),
            );
          }),
        };
      }
      const tool = tools.find((t) => t.name === input.tool);
      if (!tool) throw new Error("Subscription tool allowlist denied");
      const result = await options.runtime().sources.call({
        ownerId: input.ownerId,
        scopeId: `personal:${input.ownerId}`,
        connectorId: tool.connectorId,
        operation: tool.operation,
        args: args.parse(input.args),
      });
      options.assertAuthorized(input.ownerId);
      return result;
    },
    async deliver(input) {
      options.assertAuthorized(input.ownerId);
      const runtime = options.runtime(),
        destination = input.destination ?? "inbox";
      const fingerprint = hash(input),
        key = `${destination}:${input.key}`;
      const prior = runtime.options.database.read((sql) =>
        sql.get<{ fingerprint: string; receipt: string }>(
          "SELECT fingerprint,receipt FROM persona_host_effects WHERE owner=? AND kind='subscription' AND key=?",
          input.ownerId,
          key,
        ),
      );
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          throw new PersonaRpcError("CONFLICT", "Subscription receipt input changed");
        return JSON.parse(prior.receipt) as { receiptId: string };
      }
      const claim = JSON.stringify([input.ownerId, key]),
        active = pending.get(claim);
      if (active) {
        await active;
        return this.deliver(input);
      }
      const work = async () => {
        const id = hash([input.subscriptionId, input.sourceId, input.item.id]);
        let receiptId: string;
        if (destination === "inbox") {
          await runtime.inbox.ingestBatch({
            ownerId: input.ownerId,
            scopeId: `personal:${input.ownerId}`,
            kind: "subscription",
            account: input.sourceId,
            cursor: `subscription:${hash([key, input.item])}`,
            expectedCursor: runtime.inbox.getCursor({
              ownerId: input.ownerId,
              scopeId: `personal:${input.ownerId}`,
              kind: "subscription",
              account: input.sourceId,
            }),
            events: [
              {
                source: { kind: "subscription", account: input.sourceId, item: id },
                version: hash(input.item),
                body: input.item.body,
                attachments: input.item.attachments.map((a) => ({
                  id: a.id,
                  name: a.title ?? a.id,
                  mediaType: a.mime,
                  url: a.url,
                })),
                changedAt: Date.parse(input.item.time),
                sourceUrl: `paseo://subscription/${encodeURIComponent(input.sourceId)}/${id}`,
                raw: JSON.parse(JSON.stringify(input.item)),
                provenance: {
                  threadId: input.item.threadId,
                  occurredAt: Date.parse(input.item.time),
                },
              },
            ],
          });
          receiptId = `inbox:${id}`;
        } else {
          const sourceId = `subscription:${hash([input.ownerId, input.sourceId, input.subscriptionId, key])}`;
          const access = { ownerId: input.ownerId, projectIds: [], assistantIds: [] };
          try {
            runtime.archive.getSource(access, sourceId);
          } catch (error) {
            if (!(error instanceof Error) || !("code" in error) || error.code !== "not-found")
              throw error;
            await runtime.archive.registerSource({
              id: sourceId,
              ownerId: input.ownerId,
              scope: { type: "owner" },
              enabled: true,
            });
          }
          await runtime.archive.ingest(access, {
            sourceId,
            expectedCursor: null,
            cursor: hash([key, input.item]),
            attachments: [],
            entry: {
              id,
              version: 1,
              title: input.item.title,
              category: "document",
              summary: input.item.body.slice(0, 32000),
              body: JSON.stringify(input.item),
              entities: [],
              points: [],
            },
          });
          receiptId = `kb:${sourceId}:${id}`;
        }
        options.assertAuthorized(input.ownerId);
        const receipt = { receiptId };
        runtime.options.database.write((sql) =>
          sql.run(
            "INSERT INTO persona_host_effects VALUES (?,'subscription',?,?,?)",
            input.ownerId,
            key,
            fingerprint,
            JSON.stringify(receipt),
          ),
        );
        return receipt;
      };
      const task = work();
      pending.set(claim, task);
      try {
        return await task;
      } finally {
        pending.delete(claim);
      }
    },
  };
}
