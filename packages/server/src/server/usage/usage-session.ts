import {
  UsageInboundSchema,
  UsageOutboundSchema,
  type UsageInboundMessage,
  type UsageOutboundMessage,
  type MonthlyBudgetView,
} from "@getpaseo/protocol/usage/usage-messages";
import type { InvocationLedger } from "./invocation-ledger.js";
import type { SessionInboundMessage } from "../messages.js";

export const USAGE_CLAIM_LIMIT = 32;
export const USAGE_CLAIM_TTL_MS = 5 * 60_000;
interface ClaimOwner {
  source: object;
  expiresAt: number;
  claimed: boolean;
}
interface LiveOwner {
  history: ReadonlySet<string> | null;
}

/** Claims persist in the shared ledger; only bounded runtime presentation ownership lives here. */
export class UsageSession {
  private readonly claims = new Map<string, ClaimOwner>();
  private readonly sources = new Map<object, LiveOwner>();
  private stopped = false;
  constructor(
    private readonly ledger: InvocationLedger | undefined,
    private readonly emit: (message: UsageOutboundMessage, source?: object) => void,
    private readonly now: () => number = Date.now,
  ) {}

  async activateSource(source: object): Promise<void> {
    if (this.stopped) throw new Error("Usage session stopped");
    if (!this.ledger) return;
    if (this.sources.has(source)) throw new Error("Usage source already activated");
    const owner: LiveOwner = { history: null };
    this.sources.set(source, owner);
    try {
      // getBudgetAlerts snapshots AFTER alert creation in the same cross-process transaction.
      const alerts = await this.ledger.getBudgetAlerts();
      this.assertOwner(source, owner);
      owner.history = new Set(alerts.map((alert) => alert.id));
    } catch (error) {
      if (this.sources.get(source) === owner) this.sources.delete(source);
      throw error;
    }
  }
  isSourceReady(source: object): boolean {
    return !this.stopped && (!this.ledger || this.sources.get(source)?.history != null);
  }
  detachSource(source: object): void {
    this.sources.delete(source);
    for (const [id, owner] of this.claims) if (owner.source === source) this.claims.delete(id);
  }
  private assertOwner(source: object, owner: LiveOwner): void {
    if (this.stopped || this.sources.get(source) !== owner) throw new Error("Usage source retired");
  }
  private liveOwner(source?: object): LiveOwner {
    const owner = source && this.sources.get(source);
    if (!source || !owner?.history || this.stopped)
      throw new Error("Usage live alerts require an activated physical source");
    return owner;
  }
  dispatch(message: SessionInboundMessage, source?: object): Promise<void> | undefined {
    if (
      !message.type.startsWith("usage.analytics.") &&
      !message.type.startsWith("usage.budget.") &&
      !message.type.startsWith("usage.alerts.")
    )
      return undefined;
    const owner = source && this.sources.get(source);
    return this.handle(UsageInboundSchema.parse(message), source).catch((error: unknown) => {
      // A retired physical binding must not broadcast a late error to replacement sockets.
      if (this.stopped || (owner && this.sources.get(source!) !== owner)) return;
      throw error;
    });
  }
  private async handle(message: UsageInboundMessage, source?: object): Promise<void> {
    if (this.stopped || !this.ledger) throw new Error("Usage analytics is unavailable");
    this.pruneClaims();
    const { requestId } = message;
    const runtimeOwner = source && this.sources.get(source);
    const liveOwner = "live" in message && message.live ? this.liveOwner(source) : undefined;
    let response: UsageOutboundMessage;
    switch (message.type) {
      case "usage.analytics.query.request":
        response = {
          type: "usage.analytics.query.response",
          payload: { requestId, report: await this.ledger.report(message.query) },
        };
        break;
      case "usage.budget.get.request":
        response = {
          type: "usage.budget.get.response",
          payload: { requestId, budget: publicBudget(await this.ledger.getBudget()) },
        };
        break;
      case "usage.budget.set.request":
        await this.ledger.setBudget(message.budget);
        response = {
          type: "usage.budget.set.response",
          payload: { requestId, budget: publicBudget(await this.ledger.getBudget()) },
        };
        break;
      case "usage.budget.clear.request":
        await this.ledger.clearBudget();
        response = {
          type: "usage.budget.clear.response",
          payload: { requestId, budget: publicBudget(await this.ledger.getBudget()) },
        };
        break;
      case "usage.alerts.list.request":
        response = {
          type: "usage.alerts.list.response",
          payload: await this.listAlerts(requestId, liveOwner),
        };
        break;
      case "usage.alerts.claim.request":
        if (!source) throw new Error("Usage claim requires a physical source");
        if (liveOwner?.history!.has(message.alertId)) {
          response = {
            type: "usage.alerts.claim.response",
            payload: { requestId, alert: null },
          };
        } else response = await this.claim(message, source);
        break;
      case "usage.alerts.complete.request":
        if (!source) throw new Error("Usage completion requires a physical source");
        await this.complete(message, source);
        response = {
          type: "usage.alerts.complete.response",
          payload: { requestId, completed: true },
        };
        break;
    }
    if (this.stopped || (runtimeOwner && this.sources.get(source!) !== runtimeOwner)) return;
    this.emit(UsageOutboundSchema.parse(response), source);
  }

  private async listAlerts(
    requestId: string,
    owner?: LiveOwner,
  ): Promise<Extract<UsageOutboundMessage, { type: "usage.alerts.list.response" }>["payload"]> {
    const alerts = await this.ledger!.getBudgetAlerts();
    return {
      requestId,
      alerts: owner ? alerts.filter((alert) => !owner.history!.has(alert.id)) : alerts,
      ...(owner ? { live: true as const } : {}),
    };
  }

  private async claim(
    message: Extract<UsageInboundMessage, { type: "usage.alerts.claim.request" }>,
    source: object,
  ): Promise<Extract<UsageOutboundMessage, { type: "usage.alerts.claim.response" }>> {
    if (this.claims.has(message.alertId))
      return {
        type: "usage.alerts.claim.response",
        payload: { requestId: message.requestId, alert: null },
      };
    if (this.claims.size >= USAGE_CLAIM_LIMIT)
      throw new Error("Usage presentation claim limit reached");
    // Reserve capacity before awaiting the cross-process ledger transaction.
    const owner = { source, expiresAt: this.now() + USAGE_CLAIM_TTL_MS, claimed: false };
    this.claims.set(message.alertId, owner);
    try {
      const alert = await this.ledger!.claimBudgetAlert(message.alertId);
      if (!alert) {
        if (this.claims.get(message.alertId) === owner) this.claims.delete(message.alertId);
      } else if (
        this.stopped ||
        this.claims.get(message.alertId) !== owner ||
        this.now() >= owner.expiresAt
      ) {
        if (this.claims.get(message.alertId) === owner) this.claims.delete(message.alertId);
        throw new Error("Usage presentation claim expired");
      } else owner.claimed = true;
      return {
        type: "usage.alerts.claim.response",
        payload: { requestId: message.requestId, alert },
      };
    } catch (error) {
      if (this.claims.get(message.alertId) === owner) this.claims.delete(message.alertId);
      throw error;
    }
  }
  private async complete(
    message: Extract<UsageInboundMessage, { type: "usage.alerts.complete.request" }>,
    source: object,
  ): Promise<void> {
    const owner = this.claims.get(message.alertId);
    if (!owner || owner.source !== source || !owner.claimed)
      throw new Error("Usage alert completion requires this runtime source's live claim");
    // Consume permission before awaiting. An ambiguous failure never grants another attempt.
    this.claims.delete(message.alertId);
    if (message.outcome === "presented")
      await this.ledger!.markBudgetAlertPresented(message.alertId);
    else await this.ledger!.markBudgetAlertUnknown(message.alertId);
  }
  private pruneClaims(): void {
    const now = this.now();
    for (const [id, owner] of this.claims) if (now >= owner.expiresAt) this.claims.delete(id);
  }
  stop(): void {
    this.stopped = true;
    this.claims.clear();
    this.sources.clear();
  }
}

function publicBudget(view: MonthlyBudgetView): MonthlyBudgetView {
  return {
    ...view,
    monthlyAggregates: view.monthlyAggregates.map((month) => ({
      period: month.period,
      actualCostUsd: month.actualCostUsd,
      historicalCoverageComplete: month.historicalCoverageComplete,
      costCoverage: month.costCoverage,
      crossedThresholds: month.crossedThresholds,
      budgetPolicy: month.budgetPolicy,
    })),
  };
}
