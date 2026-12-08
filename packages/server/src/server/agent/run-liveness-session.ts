import {
  RunLivenessInboundSchema,
  RunLivenessConfigSchema,
  RunLivenessReminderSchema,
  type RunLivenessReminder,
} from "@getpaseo/protocol/run-liveness-messages";
import type { AgentManager } from "./agent-manager.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";

/** Live events only: no persistent reminder list or state replay. */
export class RunLivenessSession {
  private stopped = false;
  constructor(
    private readonly manager: Pick<
      AgentManager,
      "getRunLivenessConfig" | "configureRunLiveness" | "getAgent"
    >,
    private readonly emit: (message: SessionOutboundMessage, source?: object) => void,
    private readonly captureLive: () => (message: SessionOutboundMessage) => void,
    private readonly prepareSnapshot: (
      agent: NonNullable<ReturnType<AgentManager["getAgent"]>>,
    ) => Promise<void>,
  ) {}
  dispatch(message: SessionInboundMessage, source?: object): Promise<void> | undefined {
    if (!message.type.startsWith("run_liveness.config.")) return undefined;
    return Promise.resolve().then(() => {
      if (this.stopped) throw new Error("Run liveness session stopped");
      const request = RunLivenessInboundSchema.parse(message);
      const config =
        request.type === "run_liveness.config.set.request"
          ? this.manager.configureRunLiveness(request.config)
          : this.manager.getRunLivenessConfig();
      return this.emit(
        {
          type:
            request.type === "run_liveness.config.set.request"
              ? "run_liveness.config.set.response"
              : "run_liveness.config.get.response",
          payload: { requestId: request.requestId, config: RunLivenessConfigSchema.parse(config) },
        },
        source,
      );
    });
  }
  async reminder(reminder: RunLivenessReminder): Promise<void> {
    if (this.stopped || !this.manager.getRunLivenessConfig().enabled) return;
    const agent = this.manager.getAgent(reminder.agentId);
    if (!agent) return;
    const deliver = this.captureLive();
    await this.prepareSnapshot(agent);
    if (this.stopped || !this.manager.getRunLivenessConfig().enabled) return;
    const latestAgent = this.manager.getAgent(reminder.agentId);
    if (!latestAgent || latestAgent.pendingPermissions.size > 0) return;
    const current = latestAgent.runLiveness;
    if (
      !current ||
      !current.stalled ||
      current.runId !== reminder.liveness.runId ||
      current.lastProgressAt !== reminder.liveness.lastProgressAt ||
      current.runtimeGeneration !== reminder.liveness.runtimeGeneration ||
      current.turnId !== reminder.liveness.turnId
    )
      return;
    deliver(RunLivenessReminderSchema.parse({ type: "run_liveness.reminder", payload: reminder }));
  }
  stop(): void {
    this.stopped = true;
  }
}
