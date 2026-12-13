import type { z } from "zod";
import {
  ArchiveAccessSchema,
  knowledgeArchiveRpcSchemas as schemas,
  type ArchiveAccess,
} from "@getpaseo/protocol/knowledge-archive";
import { authorizeScope } from "./archive-access.js";
import type { KnowledgeArchiveService } from "./archive-service.js";

function bind<I extends z.ZodTypeAny, O extends z.ZodTypeAny>(
  schema: { input: I; output: O },
  handler: (input: z.output<I>) => z.input<O> | Promise<z.input<O>>,
) {
  return async (input: z.input<I>): Promise<z.output<O>> =>
    schema.output.parse(await handler(schema.input.parse(input)));
}

export function createKnowledgeArchiveApi(service: KnowledgeArchiveService, access: ArchiveAccess) {
  const trusted = ArchiveAccessSchema.parse(access);
  return {
    registerSource: bind(schemas.registerSource, (input) => {
      authorizeScope(trusted, {
        ...input,
        cursor: null,
        revision: 1,
        forgotten: false,
      });
      return service.registerSource(input);
    }),
    getSource: bind(schemas.getSource, (input) => service.getSource(trusted, input.sourceId)),
    listSources: bind(schemas.listSources, (input) => service.catalog.listSources(trusted, input)),
    setSourceEnabled: bind(schemas.setSourceEnabled, (input) =>
      service.setSourceEnabled(trusted, input),
    ),
    forgetSource: bind(schemas.forgetSource, async (input) => {
      await service.forgetSource(trusted, input.sourceId);
      return null;
    }),
    listRecords: bind(schemas.listRecords, (input) => service.catalog.listRecords(trusted, input)),
    readRecord: bind(schemas.readRecord, (input) => service.read(trusted, input)),
    readAttachment: bind(schemas.readAttachment, async (input) => ({
      base64: (await service.readAttachment(trusted, input)).toString("base64"),
    })),
    correctRecord: bind(schemas.correctRecord, (input) => service.correct(trusted, input)),
    listEntities: bind(schemas.listEntities, (input) =>
      service.catalog.listEntities(trusted, input),
    ),
    listKnowledge: bind(schemas.listKnowledge, (input) =>
      service.catalog.listKnowledge(trusted, input),
    ),
    search: bind(schemas.search, (input) => service.catalog.search(trusted, input)),
    rebuildSearchIndex: bind(schemas.rebuildSearchIndex, (input) =>
      service.catalog.rebuildSearchIndex(trusted, input),
    ),
    proposeLearning: bind(schemas.proposeLearning, (input) =>
      service.learning.propose(trusted, input),
    ),
    decideLearning: bind(schemas.decideLearning, (input) =>
      service.learning.decide(trusted, input),
    ),
    getLearning: bind(schemas.getLearning, (input) =>
      service.learning.get(trusted, input.proposalId),
    ),
    listLearning: bind(schemas.listLearning, (input) => service.learning.list(trusted, input)),
    learningAudit: bind(schemas.learningAudit, (input) => service.learning.audit(trusted, input)),
  };
}
export type KnowledgeArchiveApi = ReturnType<typeof createKnowledgeArchiveApi>;
