import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import type { ArchiveAccess, ArchiveEntry } from "@getpaseo/protocol/knowledge-archive";
import { openDaemonDatabase } from "../database/index.js";
import { knowledgeArchiveSchema } from "./archive-schema.js";
import { KnowledgeArchiveService, type ArchiveServiceOptions } from "./archive-service.js";

export const access: ArchiveAccess = {
  ownerId: "owner",
  projectIds: ["project-actual"],
  assistantIds: ["assistant-1"],
};
export const entry: ArchiveEntry = {
  id: "message-1",
  version: 1,
  title: "Review",
  category: "chat",
  summary: "Decision",
  body: "Original body",
  entities: [],
  points: [],
};
export async function fixture(
  options: Partial<Omit<ArchiveServiceOptions, "database" | "root">> = {},
) {
  const home = await mkdtemp(path.join(tmpdir(), "knowledge-archive-"));
  const root = path.join(home, "archive");
  function openDatabase() {
    return openDaemonDatabase({
      path: path.join(home, "state.sqlite"),
      modules: [knowledgeArchiveSchema],
      logger: pino({ level: "silent" }),
    });
  }
  const database = openDatabase();
  const service = new KnowledgeArchiveService({ database, root, ...options });
  await service.registerSource({
    id: "source-1",
    ownerId: access.ownerId,
    scope: { type: "owner" },
    enabled: true,
  });
  return { home, root, database, service, openDatabase };
}
export const ingestion = {
  sourceId: "source-1",
  expectedCursor: null,
  cursor: "c1",
  entry,
  attachments: [],
};
