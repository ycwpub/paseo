import type {
  ArchiveAccess,
  ArchiveContextProjection,
  ArchiveContextTopic,
  ArchiveKnowledgeContribution,
} from "@getpaseo/protocol/knowledge-archive";
import type { KnowledgeArchiveService } from "./archive-service.js";

/**
 * Projects this archive into the shape an Agent resource/context constructor can
 * consume, without touching the existing Agent construction. Every read goes
 * through the catalog, so project/assistant cross-scope filtering is applied
 * before projection; the resolver never broadens the caller's access.
 */
export interface ArchiveContextQuery {
  query?: string;
  topicId?: string;
  limit?: number;
}

export interface ArchiveContextResolver {
  resolve(access: ArchiveAccess, query?: ArchiveContextQuery): Promise<ArchiveContextProjection>;
  renderMarkdown(projection: ArchiveContextProjection): string;
}

export function createArchiveContextResolver(
  service: KnowledgeArchiveService,
): ArchiveContextResolver {
  return {
    async resolve(access, query = {}) {
      const limit = query.limit ?? 50;
      const entities = service.catalog.listEntities(access, {
        limit: 100,
        kind: "topic",
        ...(query.topicId ? { id: query.topicId } : {}),
      });
      const knowledge = service.catalog.listKnowledge(access, {
        limit: 100,
        ...(query.topicId ? { topicId: query.topicId } : {}),
      });
      const records = query.query
        ? service.catalog.search(access, { query: query.query, limit }).items
        : service.catalog.listRecords(access, { limit }).items;
      const names = new Map<string, { name: string; aliases: string[] }>();
      for (const entity of entities.items) names.set(entity.id, entity);
      const grouped = new Map<string, ArchiveKnowledgeContribution[]>();
      for (const point of knowledge.items) {
        const points = grouped.get(point.topicId) ?? [];
        points.push(point);
        grouped.set(point.topicId, points);
      }
      const topics: ArchiveContextTopic[] = [...grouped.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([topicId, points]) => {
          const entity = names.get(topicId);
          return {
            topicId,
            name: entity?.name ?? topicId,
            aliases: entity?.aliases ?? [],
            kinds: [...new Set(points.map((point) => point.kind))],
            points: points.sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id)),
          };
        });
      return {
        ownerId: access.ownerId,
        generatedAt: new Date().toISOString(),
        topics,
        entities: entities.items,
        records,
      };
    },
    renderMarkdown(projection) {
      const lines = [`# Knowledge archive (${projection.ownerId})`, ""];
      for (const topic of projection.topics) {
        lines.push(`## ${topic.name}`, "");
        for (const point of topic.points) lines.push(`- [${point.kind}] ${point.text}`);
        lines.push("");
      }
      return lines.join("\n").trimEnd() + "\n";
    },
  };
}
