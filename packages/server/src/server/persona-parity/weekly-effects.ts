import { createHash } from "node:crypto";
import type { AgentManager } from "../agent/agent-manager.js";
import type { ReviewPorts } from "../personal-media/reviews.js";
import { ReviewTodoSchema, AssistantRhythmMessageSchema } from "@getpaseo/protocol/personal-media";
import { PersonaRpcError, type PersonaParityRuntime } from "./runtime.js";

export function existingWeeklyFacts(options: {
  runtime(): PersonaParityRuntime;
  manager: Pick<AgentManager, "listAgents" | "getTimelineRowsForShare">;
  assertAuthorized(ownerId: string): void;
}): Partial<ReviewPorts> {
  return {
    async todos(input) {
      options.assertAuthorized(input.ownerId);
      const todos = options.runtime().tasks.listTodos({ ownerId: input.ownerId });
      if (todos.length > 1000)
        throw new PersonaRpcError("INVALID_INPUT", "Weekly task snapshot exceeds budget");
      return todos.map((todo) => {
        let state = "open";
        if (todo.state === "completed") state = "done";
        else if (todo.state === "canceled") state = "canceled";
        return ReviewTodoSchema.parse({
          id: todo.id,
          title: todo.title,
          state,
          createdAt: todo.createdAt,
          updatedAt: todo.updatedAt,
          closedAt: ["completed", "canceled"].includes(todo.state) ? todo.updatedAt : undefined,
          project: todo.projectId,
        });
      });
    },
    async assistantMessages(input) {
      options.assertAuthorized(input.ownerId);
      const agents = options.manager
        .listAgents()
        .filter(
          (a) =>
            !a.owner &&
            a.labels.assistantId &&
            !a.labels.personaRunId &&
            !("archivedAt" in a && a.archivedAt),
        );
      if (agents.length > 200)
        throw new PersonaRpcError("INVALID_INPUT", "Weekly Assistant snapshot exceeds budget");
      const messages = [];
      for (const agent of agents) {
        const rows = await options.manager.getTimelineRowsForShare(agent.id);
        options.assertAuthorized(input.ownerId);
        for (const row of rows)
          if (
            ["assistant_message", "user_message"].includes(row.item.type) &&
            Date.parse(row.timestamp) >= Date.parse(input.from) &&
            Date.parse(row.timestamp) < Date.parse(input.to)
          ) {
            messages.push(
              AssistantRhythmMessageSchema.parse({
                id: createHash("sha256").update(`${agent.id}:${row.seq}`).digest("hex"),
                at: row.timestamp,
              }),
            );
            if (messages.length > 5000)
              throw new PersonaRpcError("INVALID_INPUT", "Weekly message snapshot exceeds budget");
          }
      }
      return messages;
    },
  };
}
