import {
  UsageScopeQueryRequestSchema,
  UsageScopeQueryResponseSchema,
} from "@getpaseo/protocol/usage/usage-scope-messages";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import type { InvocationLedger } from "./invocation-ledger.js";
import { analyzeUsageScopes } from "./usage-scopes.js";

export class UsageScopeSession {
  private stopped = false;
  private readonly retired = new WeakSet<object>();
  constructor(
    private readonly ledger: InvocationLedger | undefined,
    private readonly emit: (message: SessionOutboundMessage, source?: object) => void,
  ) {}
  dispatch(message: SessionInboundMessage, source?: object): Promise<void> | undefined {
    if (message.type !== "usage.scopes.query.request") return undefined;
    return this.query(message, source);
  }
  private async query(message: SessionInboundMessage, source?: object) {
    if (!this.ledger || this.stopped) throw new Error("主机不支持三种粒度用量统计");
    const request = UsageScopeQueryRequestSchema.parse(message);
    const state = await this.ledger.snapshot();
    if (this.stopped || (source && this.retired.has(source))) return;
    this.emit(
      UsageScopeQueryResponseSchema.parse({
        type: "usage.scopes.query.response",
        payload: { requestId: request.requestId, report: analyzeUsageScopes(state, request.query) },
      }),
      source,
    );
  }
  detachSource(source: object) {
    this.retired.add(source);
  }
  stop() {
    this.stopped = true;
  }
}
