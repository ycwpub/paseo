import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ensurePrivateDirectory, writePrivateFileAtomicSync } from "../../private-files.js";
import { validateAgentLocalIdentityCredential } from "../../agent/agent-local-identity.js";
import { LarkHistorySkillSync } from "./lark-history-skill.js";

const INVOCATION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_INVOCATIONS = 512;
const InvocationIdSchema = z.string().uuid();
export const LarkHistoryScopeSchema = z.enum(["topic", "chat", "unresolved"]);
export type LarkHistoryScope = z.infer<typeof LarkHistoryScopeSchema>;
const LarkHistoryAnchorSchema = z
  .object({
    messageId: z.string().min(1),
    beforeTime: z.number().nullable(),
    threadId: z.string().min(1).nullable(),
    rootMessageId: z.string().min(1).nullable(),
    parentMessageId: z.string().min(1).nullable().optional(),
    quotedMessageId: z.string().min(1).nullable(),
  })
  .readonly();
export type LarkHistoryAnchor = Readonly<z.infer<typeof LarkHistoryAnchorSchema>>;

export function deriveLarkHistoryScope(input: {
  threadId: string | null;
  rootMessageId: string | null;
  parentMessageId?: string | null;
  quotedMessageId: string | null;
}): LarkHistoryScope {
  if (input.threadId || input.rootMessageId) return "topic";
  if (input.parentMessageId || input.quotedMessageId) return "unresolved";
  return "chat";
}

export const LarkInvocationContextSchema = z
  .object({
    invocationId: InvocationIdSchema,
    agentId: z.string().nullable(),
    receivingBotId: z.string().min(1),
    receivingAppId: z.string().min(1),
    historyBotId: z.string().min(1),
    historyAppId: z.string().min(1),
    userId: z.string().nullable(),
    userOpenId: z.string().nullable().optional(),
    chatId: z.string().min(1),
    threadId: z.string().min(1).nullable(),
    rootMessageId: z.string().min(1).nullable(),
    parentMessageId: z.string().min(1).nullable().optional(),
    historyScope: LarkHistoryScopeSchema,
    messageId: z.string().min(1),
    quotedMessageId: z.string().min(1).nullable(),
    beforeTime: z.number().nullable(),
    historyAnchor: LarkHistoryAnchorSchema.optional(),
    expiresAt: z.number(),
  })
  .refine((context) => context.historyScope === deriveLarkHistoryScope(context), {
    message: "Lark history scope does not match the event identity",
  });
export type LarkInvocationContext = Readonly<z.infer<typeof LarkInvocationContextSchema>>;
export type LarkInvocationInput = Omit<
  LarkInvocationContext,
  "invocationId" | "agentId" | "expiresAt" | "historyScope"
>;

export function getLarkHistoryAnchor(
  context: LarkInvocationContext | null,
): LarkHistoryAnchor | undefined {
  if (!context) return undefined;
  return LarkHistoryAnchorSchema.parse(context.historyAnchor ?? context);
}

export function getLarkRelayQuoteIdentity(anchor: LarkHistoryAnchor | undefined): {
  parentMessageId: string | null;
  quotedMessageId: string | null;
} {
  return {
    parentMessageId: anchor?.parentMessageId ?? null,
    quotedMessageId: anchor?.quotedMessageId ?? null,
  };
}

function invocationDirectory(home: string): string {
  return path.join(home, "channels", "lark-invocations");
}

function invocationPath(home: string, invocationId: string): string {
  return path.join(invocationDirectory(home), `${InvocationIdSchema.parse(invocationId)}.json`);
}

export function readLarkInvocationContext(input: {
  paseoHome: string;
  invocationId: string;
  agentId: string;
  agentIdentityCredential?: string;
  now?: number;
}): LarkInvocationContext {
  const context = LarkInvocationContextSchema.parse(
    JSON.parse(readFileSync(invocationPath(input.paseoHome, input.invocationId), "utf8")),
  );
  if (!input.agentId || context.agentId !== input.agentId) {
    throw new Error("Lark invocation does not belong to the current agent");
  }
  if (
    context.invocationId !== input.invocationId ||
    context.expiresAt <= (input.now ?? Date.now())
  ) {
    throw new Error("Lark invocation is expired or invalid");
  }
  validateAgentLocalIdentityCredential({
    paseoHome: input.paseoHome,
    agentId: context.agentId,
    agentIdentityCredential: input.agentIdentityCredential,
  });
  return Object.freeze(context);
}

export class LarkInvocationContextStore {
  private readonly currentByAgent = new Map<string, LarkInvocationContext>();
  private readonly skill: LarkHistorySkillSync;

  constructor(private readonly paseoHome: string) {
    this.skill = new LarkHistorySkillSync(paseoHome);
  }

  create(input: LarkInvocationInput): LarkInvocationContext {
    const now = Date.now();
    const directory = invocationDirectory(this.paseoHome);
    ensurePrivateDirectory(directory);
    const records: LarkInvocationContext[] = [];
    for (const name of readdirSync(directory)) {
      if (!/^[a-f0-9-]{36}\.json$/u.test(name)) continue;
      try {
        const record = LarkInvocationContextSchema.parse(
          JSON.parse(readFileSync(path.join(directory, name), "utf8")),
        );
        if (record.expiresAt > now) records.push(record);
        else rmSync(path.join(directory, name), { force: true });
      } catch {
        rmSync(path.join(directory, name), { force: true });
      }
    }
    records.sort((a, b) => a.expiresAt - b.expiresAt);
    for (const record of records.slice(0, Math.max(0, records.length - MAX_INVOCATIONS + 1))) {
      rmSync(invocationPath(this.paseoHome, record.invocationId), { force: true });
    }
    for (const [agentId, record] of this.currentByAgent) {
      if (record.expiresAt <= now) this.currentByAgent.delete(agentId);
    }
    while (this.currentByAgent.size >= MAX_INVOCATIONS) {
      this.currentByAgent.delete(this.currentByAgent.keys().next().value!);
    }
    const context = Object.freeze(
      LarkInvocationContextSchema.parse({
        ...input,
        historyScope: deriveLarkHistoryScope(input),
        invocationId: randomUUID(),
        agentId: null,
        expiresAt: now + INVOCATION_TTL_MS,
      }),
    );
    this.write(context);
    return context;
  }

  bind(context: LarkInvocationContext, agentId: string, cwd: string): LarkInvocationContext {
    const bound = Object.freeze({ ...context, agentId });
    this.write(bound);
    this.currentByAgent.delete(agentId);
    this.currentByAgent.set(agentId, bound);
    this.skill.sync(cwd);
    return bound;
  }

  getCurrentLarkInvocationContext(agentId: string): LarkInvocationContext | null {
    const context = this.currentByAgent.get(agentId);
    return context && context.expiresAt > Date.now() ? context : null;
  }

  restoreCurrent(
    agentId: string,
    previous: LarkInvocationContext | null,
    expectedInvocationId: string,
  ): void {
    if (this.currentByAgent.get(agentId)?.invocationId !== expectedInvocationId) return;
    if (previous) this.currentByAgent.set(agentId, previous);
    else this.currentByAgent.delete(agentId);
  }

  appendPrompt(prompt: string, context: LarkInvocationContext): string {
    const publicContext = {
      ...context,
      agentId: undefined,
      home: this.paseoHome,
      skill: path.join(this.skill.sourceDirectory, "SKILL.md"),
    };
    const quotedHome = `'${this.paseoHome.replace(/'/gu, "'\\''")}'`;
    return [
      prompt,
      "",
      "<lark_invocation_context>",
      JSON.stringify(publicContext),
      "This immutable context belongs to this delivery only. Use the receiving/source bot shown here, never an unrelated CLI default.",
      ...(context.historyAnchor
        ? [
            "messageId identifies the relayed delivery. historyAnchor preserves the original question identity and history cutoff; use it for source history reads.",
          ]
        : []),
      ...(context.historyScope === "unresolved"
        ? [
            "history_scope_unresolved: topic identity is unavailable; do not widen this read to the group.",
          ]
        : []),
      `Read the generated Skill before history lookup. Start with: paseo lark history index --invocation ${context.invocationId} --home ${quotedHome} --json`,
      "</lark_invocation_context>",
    ].join("\n");
  }

  private write(context: LarkInvocationContext): void {
    writePrivateFileAtomicSync(
      invocationPath(this.paseoHome, context.invocationId),
      JSON.stringify(context),
    );
  }
}
