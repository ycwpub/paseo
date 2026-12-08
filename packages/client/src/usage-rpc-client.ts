import { z } from "zod";
import {
  UsageInboundSchema,
  UsageQueryResponseSchema,
  UsageBudgetGetResponseSchema,
  UsageBudgetSetResponseSchema,
  UsageBudgetClearResponseSchema,
  UsageAlertsListResponseSchema,
  UsageAlertClaimResponseSchema,
  UsageAlertCompleteResponseSchema,
  type UsageInboundMessage,
  type UsageOutboundMessage,
  type UsageQuery,
  type MonthlyBudget,
} from "@getpaseo/protocol/usage/usage-messages";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

export interface UsageRequestOptions {
  requestId?: string;
  timeout?: number;
}

export class UsageRpcClient {
  constructor(
    private readonly sendRequest: FeatureRpcRequest,
    private readonly isSupported: () => boolean,
    private readonly isLiveSupported: () => boolean = () => false,
  ) {}

  private async request<T extends UsageOutboundMessage>(
    message: { type: UsageInboundMessage["type"] } & Record<string, unknown>,
    schema: z.ZodType<T>,
    options: UsageRequestOptions = {},
  ): Promise<T["payload"]> {
    if (!this.isSupported()) throw new Error("Daemon does not support usageAnalytics");
    if (options.timeout !== undefined) z.number().finite().positive().parse(options.timeout);
    const requestId = options.requestId ?? crypto.randomUUID();
    const request = UsageInboundSchema.parse({ ...message, requestId });
    const responseType = request.type.replace(/\.request$/, ".response") as T["type"];
    const payload = await this.sendRequest({
      requestId,
      message: request,
      responseType,
      timeout: options.timeout,
    });
    const response = schema.parse({ type: responseType, payload });
    if (response.payload.requestId !== requestId)
      throw new Error("Usage response requestId mismatch");
    return response.payload;
  }

  queryUsage(query: UsageQuery, options?: UsageRequestOptions) {
    return this.request(
      { type: "usage.analytics.query.request", query },
      UsageQueryResponseSchema,
      options,
    );
  }
  getUsageBudget(options?: UsageRequestOptions) {
    return this.request(
      { type: "usage.budget.get.request" },
      UsageBudgetGetResponseSchema,
      options,
    );
  }
  setUsageBudget(budget: MonthlyBudget, options?: UsageRequestOptions) {
    return this.request(
      { type: "usage.budget.set.request", budget },
      UsageBudgetSetResponseSchema,
      options,
    );
  }
  clearUsageBudget(options?: UsageRequestOptions) {
    return this.request(
      { type: "usage.budget.clear.request" },
      UsageBudgetClearResponseSchema,
      options,
    );
  }
  listUsageBudgetAlerts(options?: UsageRequestOptions) {
    return this.request(
      { type: "usage.alerts.list.request" },
      UsageAlertsListResponseSchema,
      options,
    );
  }
  async listUsageLiveBudgetAlerts(options?: UsageRequestOptions) {
    if (!this.isLiveSupported()) throw new Error("Daemon does not support usageLiveAlerts");
    const result = await this.request(
      { type: "usage.alerts.list.request", live: true },
      UsageAlertsListResponseSchema,
      options,
    );
    if (result.live !== true) throw new Error("Daemon did not provide a live alert boundary");
    return { ...result, live: true as const };
  }
  claimUsageLiveBudgetAlert(alertId: string, options?: UsageRequestOptions) {
    if (!this.isLiveSupported())
      return Promise.reject(new Error("Daemon does not support usageLiveAlerts"));
    return this.request(
      { type: "usage.alerts.claim.request", alertId, live: true },
      UsageAlertClaimResponseSchema,
      options,
    );
  }
  claimUsageBudgetAlert(alertId: string, options?: UsageRequestOptions) {
    return this.request(
      { type: "usage.alerts.claim.request", alertId },
      UsageAlertClaimResponseSchema,
      options,
    );
  }
  completeUsageBudgetAlert(
    alertId: string,
    outcome: "presented" | "unknown",
    options?: UsageRequestOptions,
  ) {
    return this.request(
      { type: "usage.alerts.complete.request", alertId, outcome },
      UsageAlertCompleteResponseSchema,
      options,
    );
  }
}
