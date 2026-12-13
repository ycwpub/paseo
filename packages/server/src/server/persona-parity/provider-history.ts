import { createHash } from "node:crypto";
import type { AgentManager } from "../agent/agent-manager.js";
import type { RuntimeAdapter } from "../execution-mesh/runtime.js";
import { readCursorHistory, readDshHistory } from "../execution-mesh/native.js";
import { z } from "zod";
import path from "node:path";
import { PersonaRpcError, type PersonaAuthority } from "./runtime.js";

export const NativeHistoryBindingsSchema = z
  .array(
    z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("cursor"),
        root: z.string().refine(path.isAbsolute),
        sessionId: z.string().min(1).max(256),
        chat: z.string().max(4096),
        transcript: z.string().max(4096),
      }),
      z.strictObject({
        kind: z.literal("dsh"),
        root: z.string().refine(path.isAbsolute),
        sessionId: z.string().min(1).max(256),
        file: z.string().max(4096),
      }),
    ]),
  )
  .max(128);

export function existingProviderHistory(
  manager: Pick<AgentManager, "getAgent" | "getTimelineRowsForShare">,
  authority: PersonaAuthority,
): RuntimeAdapter {
  const original = (id: string) => {
    const agent = manager.getAgent(id);
    if (
      authority.principalId !== "owner" ||
      !authority.allows("daemon.read") ||
      !agent ||
      agent.owner ||
      agent.labels.personaRunId ||
      ("archivedAt" in agent && agent.archivedAt)
    )
      throw new PersonaRpcError("FORBIDDEN", "Original provider history authority denied");
    return agent;
  };
  return {
    capabilities: [],
    async inspect(id) {
      const agent = original(id);
      return { owner: "owner", revision: agent.updatedAt.getTime(), takeover: false };
    },
    async history(id) {
      original(id);
      const rows = await manager.getTimelineRowsForShare(id);
      original(id);
      return rows.flatMap((row) =>
        row.item.type === "assistant_message" || row.item.type === "user_message"
          ? [
              {
                id: createHash("sha256").update(`${id}:${row.seq}`).digest("hex"),
                sessionId: id,
                at: Date.parse(row.timestamp),
                text: row.item.text,
              },
            ]
          : [],
      );
    },
    async mutate() {
      throw new PersonaRpcError("FORBIDDEN", "Native history is read-only");
    },
  };
}

/** Exact daemon-owned paths and session bindings. Wire input cannot choose a filesystem root. */
export function configuredNativeHistory(
  raw: z.input<typeof NativeHistoryBindingsSchema>,
  authority: PersonaAuthority,
): Record<string, RuntimeAdapter> {
  const bindings = NativeHistoryBindingsSchema.parse(raw),
    adapters: Record<string, RuntimeAdapter> = {};
  if (new Set(bindings.map((b) => `${b.kind}:${b.sessionId}`)).size !== bindings.length)
    throw new Error("Duplicate native history binding");
  for (const kind of ["cursor", "dsh"] as const)
    if (bindings.some((b) => b.kind === kind)) {
      const resolve = (id: string) => {
        if (authority.principalId !== "owner" || !authority.allows("daemon.read"))
          throw new PersonaRpcError("FORBIDDEN", "Native history authority denied");
        const binding = bindings.find((b) => b.kind === kind && b.sessionId === id);
        if (!binding)
          throw new PersonaRpcError("FORBIDDEN", "Native history session is not configured");
        return binding;
      };
      adapters[kind] = {
        capabilities: [],
        async inspect(id) {
          resolve(id);
          return { owner: "owner", revision: 0, takeover: false };
        },
        async history(id) {
          const b = resolve(id);
          const rows =
            b.kind === "dsh"
              ? await readDshHistory(b.root, b.file, id)
              : await readCursorHistory(b.root, b.chat, b.transcript, id);
          resolve(id);
          return rows;
        },
        async mutate() {
          throw new PersonaRpcError("FORBIDDEN", "Native history is read-only");
        },
      };
    }
  return adapters;
}
