import {
  ExportDomainSchema,
  type DomainPrincipal,
  type DomainExport,
} from "../../../../protocol/src/personal-domains.js";
import type { DirectionService } from "./directions.js";
import type { BookService } from "./rules.js";
import type { ToneService } from "./tones.js";
import type { PageService } from "./pages.js";
import { DomainService, access, parse, fail } from "./core.js";
import { exportOffice, type OfficeSnapshot, type OfficeCell } from "./office.js";

export interface ExportSources {
  directions: DirectionService;
  books: BookService;
  tones: ToneService;
  pages: PageService;
}
export class DomainExportService extends DomainService {
  export(p: DomainPrincipal, input: unknown, sources: ExportSources): DomainExport {
    access(p);
    const i = parse(ExportDomainSchema, input);
    const snapshot = this.database.read((): OfficeSnapshot => {
      const rows: OfficeCell[][] = [];
      let title: string;
      if (i.source === "book") {
        const book = sources.books.get(p, { id: i.id });
        title = book.title;
        if (book.kind === "factbook") {
          for (const fact of sources.books.facts(p, {
            bookId: book.id,
            history: i.history,
          }))
            rows.push([
              "fact",
              fact.id,
              fact.slot,
              fact.value.type === "list" ? JSON.stringify(fact.value.value) : fact.value.value,
              fact.version,
              JSON.stringify({
                type: fact.value.type,
                validFrom: fact.validFrom,
                expiresAt: fact.expiresAt,
                publisherId: fact.publisherId,
                supersedesId: fact.supersedesId,
                supersededBy: fact.supersededBy,
                withdrawn: fact.withdrawn,
              }),
            ]);
        } else {
          const rules = sources.books.rules(p, {
            bookId: book.id,
            history: i.history,
          });
          const revisions = i.history
            ? rules.flatMap((rule) => sources.books.ruleHistory(p, { id: rule.id }))
            : rules;
          for (const rule of revisions) {
            if (i.role && !rule.roles.includes(i.role) && !rule.roles.includes("*")) continue;
            rows.push([
              "rule",
              rule.id,
              rule.roles.join(", "),
              rule.text,
              rule.version,
              JSON.stringify({
                priority: rule.priority,
                reviewAt: rule.reviewAt,
                expiresAt: rule.expiresAt,
                withdrawn: rule.withdrawn,
              }),
            ]);
          }
        }
      } else if (i.source === "direction") {
        const direction = sources.directions.get(p, { id: i.id });
        title = direction.title;
        const ds = sources.directions.list(p, {});
        const gs = sources.directions.goals(p, {});
        const visit = (id: string) => {
          const d = ds.find((candidate) => candidate.id === id)!;
          rows.push([
            "direction",
            d.id,
            d.title,
            d.managerId,
            d.version,
            JSON.stringify({ parentId: d.parentId, archived: d.archived }),
          ]);
          for (const g of gs.filter((candidate) => candidate.directionId === id))
            rows.push([
              "goal",
              g.id,
              g.title,
              g.progress,
              g.version,
              JSON.stringify({
                state: g.state,
                managerId: g.managerId,
                taskId: g.taskId,
                agentId: g.agentId,
                waitReason: g.waitReason,
              }),
            ]);
          for (const child of ds.filter((candidate) => candidate.parentId === id)) visit(child.id);
        };
        visit(direction.id);
      } else if (i.source === "tone") {
        const tone = sources.tones.get(p, { id: i.id });
        title = tone.title;
        rows.push([
          "tone",
          tone.id,
          tone.title,
          tone.instruction,
          tone.version,
          JSON.stringify({
            guardrails: tone.guardrails,
            confirmed: tone.confirmed,
          }),
        ]);
      } else {
        if (!i.scopeId) fail("INVALID_INPUT", "Page export needs scopeId");
        const page = sources.pages.get(p, { id: i.id, scopeId: i.scopeId });
        title = page.title;
        for (const element of page.elements)
          rows.push([
            element.kind,
            element.key,
            element.label,
            element.value,
            page.version,
            JSON.stringify({ status: page.status, watch: page.watch }),
          ]);
        for (const reading of sources.pages.readings(p, {
          id: page.id,
          scopeId: page.scopeId,
        }))
          rows.push([
            "reading",
            reading.id,
            reading.key,
            reading.value,
            page.version,
            JSON.stringify({ at: reading.at, routineId: reading.routineId }),
          ]);
      }
      return {
        title,
        header: ["Kind", "ID", "Label", "Value", "Version", "Detail"],
        rows,
      };
    });
    return exportOffice(snapshot, i.format, i.source);
  }
}
