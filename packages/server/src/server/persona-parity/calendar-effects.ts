import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AgentManager } from "../agent/agent-manager.js";
import type { ReviewPorts } from "../personal-media/reviews.js";
import type { PersonaParityRuntime } from "./runtime.js";
import { PersonaRpcError } from "./runtime.js";
import { z } from "zod";
import type { DeviceToolCall } from "@getpaseo/protocol/device-tools";

/** Calendar writes remain in the original device queue, with independent device confirmation. */
export function nativeCalendarReviews(options: {
  runtime(): PersonaParityRuntime;
  manager: Pick<AgentManager, "getAgent" | "getPendingPermissions">;
  agentId: string;
  assertAuthorized(ownerId: string): void;
}): Pick<ReviewPorts, "schedule" | "cancelSchedule"> {
  const queue = async (ownerId: string, key: string, call: DeviceToolCall) => {
    options.assertAuthorized(ownerId);
    const agent = options.manager.getAgent(options.agentId);
    if (
      !agent ||
      agent.owner ||
      agent.labels.personaRunId ||
      ("archivedAt" in agent && agent.archivedAt)
    )
      throw new PersonaRpcError("FORBIDDEN", "Original calendar Agent is not active");
    const original = options.manager
      .getPendingPermissions(agent.id)
      .find(
        (p) => p.kind === "tool" && p.name === call.tool && isDeepStrictEqual(p.input, call.args),
      );
    if (!original)
      throw new PersonaRpcError("UNAVAILABLE", `Exact original ${call.tool} request is required`);
    const requestId = createHash("sha256")
      .update(JSON.stringify([ownerId, key, call.tool]))
      .digest("hex");
    const deadline = Date.now() + 120000;
    let existing = false;
    try {
      options.runtime().devices.get(ownerId, requestId);
      existing = true;
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "Request not found") throw error;
    }
    if (!existing)
      options.runtime().devices.enqueue(ownerId, {
        requestId,
        agentId: agent.id,
        permissionId: original.id,
        deadline,
        call,
        queueIfOffline: false,
      });
    while (Date.now() < deadline) {
      options.assertAuthorized(ownerId);
      const view = options.runtime().devices.get(ownerId, requestId);
      if (view.state === "succeeded" && view.result?.status === "succeeded")
        return { requestId, output: view.result.output };
      if (["failed", "expired", "unknown"].includes(view.state))
        throw new PersonaRpcError(
          "OPERATION_FAILED",
          "Native calendar outcome is not successful; reconcile original queue",
        );
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new PersonaRpcError(
      "OPERATION_FAILED",
      "Native calendar confirmation timed out; inspect original queue before retrying",
    );
  };
  return {
    async schedule(input) {
      options.assertAuthorized(input.ownerId);
      const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex"),
        database = options.runtime().options.database;
      const prior = database.read((sql) =>
        sql.get<{ fingerprint: string; receipt: string }>(
          "SELECT fingerprint,receipt FROM persona_host_effects WHERE owner=? AND kind='calendar' AND key=?",
          input.ownerId,
          input.key,
        ),
      );
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          throw new PersonaRpcError("CONFLICT", "Calendar request changed");
        return { receiptId: JSON.parse(prior.receipt).receiptId as string };
      }
      const result = await queue(input.ownerId, input.key, {
        tool: "calendar.create",
        args: {
          title: `Review ${input.reviewId}`,
          start: Date.parse(input.from),
          end: Date.parse(input.to),
        },
      });
      const event = z.object({ id: z.string().min(1).max(256) }).parse(result.output);
      const receiptId = `native-calendar:${result.requestId}`;
      database.write((sql) =>
        sql.run(
          "INSERT OR IGNORE INTO persona_host_effects VALUES (?,'calendar',?,?,?)",
          input.ownerId,
          input.key,
          fingerprint,
          JSON.stringify({ receiptId, eventId: event.id }),
        ),
      );
      return { receiptId };
    },
    async cancelSchedule(input) {
      options.assertAuthorized(input.ownerId);
      const receipts = options
        .runtime()
        .options.database.read((sql) =>
          sql.all<{ receipt: string }>(
            "SELECT receipt FROM persona_host_effects WHERE owner=? AND kind='calendar'",
            input.ownerId,
          ),
        );
      const receipt = receipts
        .map((r) => JSON.parse(r.receipt) as { receiptId: string; eventId: string })
        .find((r) => r.receiptId === input.receiptId);
      if (!receipt)
        throw new PersonaRpcError("FORBIDDEN", "Calendar receipt is not owned by this principal");
      await queue(input.ownerId, input.key, {
        tool: "calendar.delete",
        args: { id: receipt.eventId },
      });
    },
  };
}
