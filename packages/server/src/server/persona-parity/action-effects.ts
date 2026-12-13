import { createHash } from "node:crypto";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AssistantStore } from "../assistants/assistant-store.js";
import type { DaemonDatabase, SchemaModule } from "../database/index.js";
import type {
  PersonalExperienceService,
  ExperienceActionPorts,
} from "../personal-experience/index.js";
import type {
  ExperienceAction,
  ExperiencePrincipal,
  ExperienceSubmission,
} from "@getpaseo/protocol/personal-experience";

export const originalActionSchema: SchemaModule = {
  name: "persona_original_actions",
  migrations: [
    {
      up(sql) {
        sql.exec(`CREATE TABLE persona_original_actions (
    card TEXT PRIMARY KEY, conversation TEXT NOT NULL, request TEXT NOT NULL,
    version TEXT NOT NULL, expires INTEGER NOT NULL,
    UNIQUE(conversation,request,version));`);
      },
    },
  ],
};
type Request = ReturnType<AgentManager["getPendingPermissions"]>[number];
interface SourceRow {
  card: string;
  conversation: string;
  request: string;
  version: string;
  expires: number;
}
const fingerprint = (request: Request) =>
  createHash("sha256").update(JSON.stringify(request)).digest("hex");

/** Only the daemon's pending tool requests can mint action authority. */
export class OriginalExperienceActions implements ExperienceActionPorts {
  private unsubscribe?: () => void;
  constructor(
    private readonly options: {
      database: DaemonDatabase;
      experience: PersonalExperienceService;
      manager: Pick<
        AgentManager,
        "getAgent" | "listAgents" | "getPendingPermissions" | "subscribe" | "respondToPermission"
      >;
      assistants: Pick<AssistantStore, "get">;
      allows(permission: "daemon.read" | "daemon.manage" | "workspace.write"): boolean;
      onError?(error: unknown): void;
    },
  ) {}
  private owned(conversation: string) {
    const agent = this.options.manager.getAgent(conversation);
    return (
      agent &&
      !agent.owner &&
      !agent.labels.personaRunId &&
      agent.labels.assistantId &&
      !("archivedAt" in agent && agent.archivedAt) &&
      this.options.assistants.get(agent.labels.assistantId)
    );
  }
  private authorized(principal: ExperiencePrincipal) {
    return (
      principal.ownerId === "owner" &&
      principal.scopes.includes("experience:send") &&
      this.options.allows("daemon.read") &&
      this.options.allows("daemon.manage") &&
      this.options.allows("workspace.write")
    );
  }
  private produce(conversation: string, request: Request) {
    if (!this.owned(conversation) || request.kind !== "tool") return;
    const choices = request.actions?.length ? request.actions.map((a) => a.id) : ["allow", "deny"];
    if (
      choices.length > 50 ||
      choices.some((id) => !id || id.length > 200) ||
      new Set(choices).size !== choices.length
    )
      return;
    const version = fingerprint(request);
    this.options.database.write((sql) => {
      if (
        sql.get(
          "SELECT card FROM persona_original_actions WHERE conversation=? AND request=? AND version=?",
          conversation,
          request.id,
          version,
        )
      )
        return;
      const card = this.options.experience.createCard(
        { ownerId: "owner", scopes: ["experience:write"] },
        {
          conversationId: conversation,
          title: `Review ${request.name ?? "tool request"}`.slice(0, 500),
          kind: "form",
          fields: [
            {
              id: "decision",
              label: "Original tool permission",
              kind: "choice",
              options: choices,
              required: true,
            },
          ],
          values: {},
        },
      );
      sql.run(
        "INSERT INTO persona_original_actions VALUES(?,?,?,?,?)",
        card.id,
        conversation,
        request.id,
        version,
        Date.now() + 300000,
      );
    });
  }
  start() {
    if (this.unsubscribe) return;
    this.unsubscribe = this.options.manager.subscribe((event) => {
      if (event.type !== "agent_stream" || event.event.type !== "permission_requested") return;
      try {
        this.produce(event.agentId, event.event.request);
      } catch (error) {
        this.options.onError?.(error);
      }
    });
    for (const agent of this.options.manager.listAgents()) {
      if (!this.owned(agent.id)) continue;
      try {
        for (const request of this.options.manager.getPendingPermissions(agent.id))
          this.produce(agent.id, request);
      } catch (error) {
        this.options.onError?.(error);
      }
    }
  }
  private current(principal: ExperiencePrincipal, submission: ExperienceSubmission) {
    if (!this.authorized(principal)) return;
    const row = this.options.database.read((sql) =>
      sql.get<SourceRow>("SELECT * FROM persona_original_actions WHERE card=?", submission.cardId),
    );
    if (
      !row ||
      row.expires <= Date.now() ||
      !this.owned(row.conversation) ||
      submission.expectedRevision !== 1
    )
      return;
    const card = this.options.experience
      .listCards({ ownerId: "owner", scopes: ["experience:read"] }, row.conversation)
      .find((c) => c.id === row.card);
    if (!card || card.revision !== 2 || card.submission?.id !== submission.id) return;
    const request = this.options.manager
      .getPendingPermissions(row.conversation)
      .find((r) => r.id === row.request);
    if (!request || fingerprint(request) !== row.version) return;
    if (
      Object.keys(submission.values).length !== 1 ||
      typeof submission.values.decision !== "string"
    )
      return;
    const action = request.actions?.find((a) => a.id === submission.values.decision);
    if (request.actions?.length ? !action : !["allow", "deny"].includes(submission.values.decision))
      return;
    return {
      row,
      request,
      response: action
        ? { behavior: action.behavior, selectedActionId: action.id }
        : { behavior: submission.values.decision as "allow" | "deny" },
    };
  }
  source(principal: ExperiencePrincipal, submission: ExperienceSubmission) {
    const current = this.current(principal, submission);
    if (!current) return;
    return {
      cardId: current.row.card,
      conversationId: current.row.conversation,
      version: current.row.version,
      trusted: true,
      expiresAt: current.row.expires,
    };
  }
  async authorize(principal: ExperiencePrincipal, action: ExperienceAction) {
    if (!this.authorized(principal)) return false;
    const submission = this.options.database.read((sql) =>
      sql.get<{ payload: string }>(
        "SELECT payload FROM experience_submissions WHERE id=? AND owner_id=? AND mode='live'",
        action.submissionId,
        principal.ownerId,
      ),
    );
    if (!submission) return false;
    const source = this.source(principal, JSON.parse(submission.payload));
    return (
      source?.version === action.sourceVersion && source.conversationId === action.conversationId
    );
  }
  async deliver(
    principal: ExperiencePrincipal,
    input: Parameters<ExperienceActionPorts["deliver"]>[1],
  ) {
    const current = this.current(principal, input.submission);
    if (
      !current ||
      current.row.version !== input.action.sourceVersion ||
      current.row.conversation !== input.action.conversationId
    )
      return { outcome: "not_sent" as const };
    await this.options.manager.respondToPermission(
      current.row.conversation,
      current.row.request,
      current.response,
    );
    return { outcome: "sent" as const };
  }
  close() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }
}
