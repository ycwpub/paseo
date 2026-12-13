import type { DomainPrincipal, DomainExport } from "../../../../protocol/src/personal-domains.js";
import type { DaemonDatabase } from "../database/index.js";
import { type DomainOptions, fail } from "./core.js";
import { DirectionService } from "./directions.js";
import { BookService } from "./rules.js";
import { ToneService } from "./tones.js";
import { PageService } from "./pages.js";
import { HealthService } from "./health.js";
import { DomainExportService } from "./exports.js";
import { AuthorityService, type AuthoritySource } from "./authority.js";
import { PromptContextService } from "./agent-context.js";
import { CodexGoalSync, type CodexGoalTransport } from "./codex-goals.js";
import { PageExecutor } from "./page-executor.js";

export { personalDomainsSchema, personalHealthSchema, personalDomainSchemas } from "./schema.js";
export { PersonalDomainError, type DomainOptions } from "./core.js";
export { DirectionService } from "./directions.js";
export { BookService } from "./rules.js";
export { ToneService } from "./tones.js";
export { PageService } from "./pages.js";
export { HealthService } from "./health.js";
export { DomainExportService } from "./exports.js";
export { AuthorityService, type AuthoritySource } from "./authority.js";
export { PromptContextService, type PromptSources } from "./agent-context.js";
export { PageExecutor } from "./page-executor.js";
export {
  CodexGoalSync,
  codexGoalGeneration,
  type CodexGoalTarget,
  type CodexGoalTransport,
  type CodexGoalInput,
} from "./codex-goals.js";
export type {
  DomainPrincipal,
  PersonalDomainMethod,
  DomainExport,
  Direction,
  DirectionProjection,
  Goal,
  DomainEvent,
  Book,
  Fact,
  Rule,
  Tone,
  ToneBinding,
  ToneResolution,
  Page,
  PageReading,
  HealthGrant,
  Intake,
  Workout,
  HealthProfile,
  AuthoritativeTask,
  AuthoritativeAgent,
  GoalAuthority,
  AuthorityReport,
  PromptContext,
  RoutineRunResult,
  PageWatchState,
  CodexGoalSync as CodexGoalSyncParams,
} from "../../../../protocol/src/personal-domains.js";

/** Injection points the parent wiring supplies; every field is optional and defaults to inert behavior. */
export interface PersonalDomainOptions extends DomainOptions {
  /** Authoritative task/Agent truth plus ownership transfer hooks. Defaults ignore all links. */
  authority?: AuthoritySource;
  /** Codex goal transport; without it the sync book records nothing. */
  codexSync?: CodexGoalTransport;
}

/** Parent wiring supplies a trusted principal; RPC input must never select the principal. */
export class PersonalDomains {
  readonly directions: DirectionService;
  readonly books: BookService;
  readonly tones: ToneService;
  readonly pages: PageService;
  readonly health: HealthService;
  readonly authority: AuthorityService;
  readonly prompt: PromptContextService;
  readonly executor: PageExecutor;
  readonly codex: CodexGoalSync;
  private readonly exporter: DomainExportService;
  private readonly methods = new Map<string, (p: DomainPrincipal, input: unknown) => unknown>();

  constructor(
    readonly database: DaemonDatabase,
    options: PersonalDomainOptions = {},
  ) {
    this.directions = new DirectionService(database, options);
    this.books = new BookService(database, options);
    this.tones = new ToneService(database, options);
    this.pages = new PageService(database, options);
    this.health = new HealthService(database, options);
    this.authority = new AuthorityService(database, options, options.authority);
    this.prompt = new PromptContextService(database, options, this);
    this.executor = new PageExecutor(database, options, this.pages);
    this.codex = new CodexGoalSync(options.codexSync);
    this.exporter = new DomainExportService(database, options);
    this.methods.set("export", this.export.bind(this));
    this.register("directions", this.directions, [
      "create",
      "get",
      "list",
      "update",
      "remove",
      "succeed",
      "createGoal",
      "getGoal",
      "goals",
      "updateGoal",
      "removeGoal",
      "tree",
      "events",
    ]);
    this.register("books", this.books, [
      "create",
      "get",
      "list",
      "update",
      "remove",
      "writeFact",
      "getFact",
      "facts",
      "withdrawFact",
      "renderFacts",
      "writeRule",
      "getRule",
      "rules",
      "ruleHistory",
      "updateRule",
      "removeRule",
      "renderRules",
      "reviewDue",
    ]);
    this.register("tones", this.tones, [
      "create",
      "get",
      "list",
      "update",
      "remove",
      "bind",
      "bindings",
      "unbind",
      "resolve",
    ]);
    this.register("pages", this.pages, [
      "create",
      "get",
      "list",
      "keep",
      "patch",
      "restore",
      "history",
      "pause",
      "bindRoutine",
      "writeReading",
      "readings",
      "alerts",
      "remove",
    ]);
    this.register("health", this.health, [
      "authorize",
      "grants",
      "revoke",
      "createIntake",
      "getIntake",
      "listIntakes",
      "updateIntake",
      "removeIntake",
      "createWorkout",
      "getWorkout",
      "listWorkouts",
      "updateWorkout",
      "removeWorkout",
      "createProfile",
      "getProfile",
      "updateProfile",
      "removeProfile",
      "summary",
      "notifications",
      "tombstones",
    ]);
    this.register("authority", this.authority, ["validate", "aggregate", "takeover"]);
    this.methods.set("context", this.prompt.build.bind(this.prompt));
    this.methods.set("runRoutine", this.executor.runRoutine.bind(this.executor));
    this.methods.set("watch", this.executor.watch.bind(this.executor));
  }
  private register<T>(
    prefix: string,
    service: T,
    names: Array<
      {
        [K in keyof T]: T[K] extends (p: DomainPrincipal, input: unknown) => unknown ? K : never;
      }[keyof T]
    >,
  ): void {
    for (const name of names) {
      const method = service[name] as (p: DomainPrincipal, input: unknown) => unknown;
      this.methods.set(`${prefix}.${String(name)}`, method.bind(service));
    }
  }
  publicMethods(): string[] {
    return [...this.methods.keys()].sort();
  }
  export(p: DomainPrincipal, input: unknown): DomainExport {
    return this.exporter.export(p, input, this);
  }
  call(p: DomainPrincipal, method: string, input: unknown): unknown {
    const handler = this.methods.get(method);
    if (!handler) fail("UNKNOWN_METHOD");
    return handler(p, input);
  }
}
