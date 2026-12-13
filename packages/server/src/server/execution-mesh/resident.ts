import { z } from "zod";
import {
  AntigravitySessionIdentitySchema,
  MeshHistoryItemSchema,
  MeshIdSchema,
  ResidentHistoryEventSchema,
  ResidentSessionListSchema,
  type MeshHistoryItem,
} from "../../../../protocol/src/execution-mesh.js";
import { assertBoundedJson } from "../../../../protocol/src/extension-compatibility.js";
import { antigravityRemoteInstance } from "./native.js";
import { RuntimeRejected, type RuntimeAdapter } from "./runtime.js";

/** Injection seam for the original `persona-runtime.v1` resident socket; the parent owns the listener. */
export interface ResidentRuntimeTransport {
  listSessions(): Promise<unknown>;
  history(sessionId: string, sinceSeq: number): Promise<unknown>;
  send(sessionId: string, text: string): Promise<unknown>;
  cancel?(sessionId: string): Promise<unknown>;
}

/** Projects the original resident item stream into bounded generic mesh history. */
export function projectResidentHistory(input: unknown, sessionId: string): MeshHistoryItem[] {
  MeshIdSchema.parse(sessionId);
  assertBoundedJson(input, 4 * 1024 * 1024);
  const records = Array.isArray(input) ? input : (input as { items?: unknown }).items;
  if (!Array.isArray(records) || records.length > 5000)
    throw new Error("Resident history records exceeded");
  const items = records.map((record) => {
    const item = ResidentHistoryEventSchema.parse(record);
    return MeshHistoryItemSchema.parse({
      id: item.id,
      sessionId: item.sessionId,
      ...(item.parentId ? { parentId: item.parentId } : {}),
      at: item.at,
      text: item.text,
      ...(item.deleted ? { deleted: item.deleted } : {}),
    });
  });
  if (items.some((i) => i.sessionId !== sessionId))
    throw new Error("Resident history session identity denied");
  return items;
}

/** Binds an Antigravity remote session to an adapter ID without impersonating a local `agy` engine. */
export function antigravitySessionBinding(input: {
  home: string;
  project: boolean;
  sessionId: string;
}) {
  const parsed = AntigravitySessionIdentitySchema.parse(input);
  const instance = antigravityRemoteInstance({ home: parsed.home });
  if (!parsed.sessionId.startsWith(instance.prefix))
    throw new RuntimeRejected("Antigravity remote session identity denied");
  return {
    adapterId: instance.launcher,
    sessionId: parsed.sessionId,
    project: parsed.project,
    configDir: instance.configDir,
  };
}

/** Live resident sessions are writable and observable; registration never implies unsupported control. */
export function createResidentRuntimeAdapter(input: {
  owner: string;
  sessionId: string;
  transport: ResidentRuntimeTransport;
}): RuntimeAdapter {
  MeshIdSchema.parse(input.owner);
  MeshIdSchema.parse(input.sessionId);
  async function inspect(sessionId: string) {
    const listed = ResidentSessionListSchema.parse(await input.transport.listSessions());
    const session = listed.sessions.find((s) => s.sessionId === sessionId);
    if (!session) throw new RuntimeRejected("Resident session unavailable");
    return {
      revision: session.updatedAt,
      owner: input.owner,
      takeover: true,
      ...(session.parentId ? { parentId: session.parentId } : {}),
    };
  }
  return {
    capabilities: ["prompt", "cancel"],
    inspect,
    async history(sessionId) {
      const raw = await input.transport.history(sessionId, 0);
      return projectResidentHistory(raw, sessionId);
    },
    async mutate(command) {
      if (command.principal !== input.owner) throw new RuntimeRejected("Resident owner denied");
      if (command.method === "cancel") {
        if (!input.transport.cancel) throw new RuntimeRejected("Resident cancel unavailable");
        return input.transport.cancel(command.sessionId);
      }
      const text = z
        .object({ text: z.string().min(1).max(64000) })
        .passthrough()
        .parse(command.params ?? {}).text;
      return input.transport.send(command.sessionId, text);
    },
  };
}
