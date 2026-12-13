import { z } from "zod";
import {
  DomainId,
  PromptContextSchema,
  type DomainPrincipal,
  type PromptContext,
} from "../../../../protocol/src/personal-domains.js";
import { DomainService, access, parse } from "./core.js";
import type { DirectionService } from "./directions.js";
import type { BookService } from "./rules.js";
import type { ToneService } from "./tones.js";

/**
 * Deterministic Agent prompt fragments (gap 10, D06-D08). It is the missing production caller that turns
 * factbooks, rulebooks and tonecards into prompt text: fixed ordering, no volatile metadata, and the tone
 * card resolved through the same task/Agent/direction/owner inheritance chain (including explicit none).
 */
export interface PromptSources {
  directions: DirectionService;
  books: BookService;
  tones: ToneService;
}
export const PromptContextInput = z.strictObject({
  factbookIds: z.array(DomainId).optional(),
  rulebookIds: z.array(DomainId).optional(),
  role: DomainId.optional(),
  directionId: DomainId.optional(),
  taskId: DomainId.optional(),
  agentId: DomainId.optional(),
});
export type PromptContextInput = z.infer<typeof PromptContextInput>;

export class PromptContextService extends DomainService {
  constructor(
    database: import("../database/index.js").DaemonDatabase,
    options: import("./core.js").DomainOptions = {},
    private readonly sources: PromptSources,
  ) {
    super(database, options);
  }

  build(p: DomainPrincipal, input: unknown): PromptContext {
    access(p);
    const i = parse(PromptContextInput, input);
    const books = this.sources.books.list(p, {});
    const factbooks = (i.factbookIds ?? books.filter((b) => b.kind === "factbook").map((b) => b.id))
      .filter((id, index, all) => all.indexOf(id) === index)
      .sort();
    const rulebooks = (i.rulebookIds ?? books.filter((b) => b.kind === "rulebook").map((b) => b.id))
      .filter((id, index, all) => all.indexOf(id) === index)
      .sort();
    const facts = factbooks
      .map((id) => {
        const book = this.sources.books.get(p, { id });
        return `# ${book.title}\n${this.sources.books.renderFacts(p, { id })}`;
      })
      .join("\n")
      .trim();
    const rules = rulebooks
      .map((id) => {
        const book = this.sources.books.get(p, { id });
        const body = this.sources.books
          .rules(p, { bookId: id })
          .filter((r) => !i.role || r.roles.includes(i.role) || r.roles.includes("*"))
          .map((r) => `${r.text.replace(/\r\n?/g, "\n")}\n`)
          .join("");
        return `# ${book.title}\n${body}`;
      })
      .join("\n")
      .trim();
    const tone = this.sources.tones.resolve(p, {
      directionId: i.directionId,
      taskId: i.taskId,
      agentId: i.agentId,
    });
    const directions = this.sources.directions
      .list(p, {})
      .map((d) => ({ id: d.id, title: d.title, managerId: d.managerId }));
    return PromptContextSchema.parse({
      facts,
      rules,
      tone: tone.instruction.trim(),
      toneExplicitNone: tone.explicitNone,
      directions,
    });
  }
}
