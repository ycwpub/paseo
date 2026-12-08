import {
  ExternalSessionInboundSchema,
  ExternalSessionOutboundSchema,
  type ExternalSessionBindingView,
  type ExternalSessionInboundMessage,
  type ExternalSessionOutboundMessage,
} from "@getpaseo/protocol/external-session/external-session-messages";
import {
  discoverExternalSessions,
  type ExternalSessionDescriptor,
} from "./external-session-discovery.js";
import type { ExternalSessionBinding } from "./external-session-manager.js";
import type { ExternalSessionRuntime } from "./external-session-runtime.js";
import type { SessionInboundMessage } from "../server/messages.js";

/** 绑定脱敏：显式复制允许字段，杜绝把未来新增的 input 字段带进 RPC。 */
export function sanitizeExternalSessionBinding(
  binding: ExternalSessionBinding,
): ExternalSessionBindingView {
  return {
    bindingId: binding.bindingId,
    pid: binding.pid,
    startTime: binding.startTime,
    executable: binding.executable,
    uid: binding.uid,
    sourceEndpoint: binding.sourceEndpoint,
    nativeSession: binding.nativeSession,
    exclusiveLease: binding.exclusiveLease,
    shared: binding.shared,
    generation: binding.generation,
    cursor: binding.cursor,
    maxCursor: binding.maxCursor,
    leasedUntil: binding.leasedUntil,
    attachedAt: binding.attachedAt,
  };
}

/** 会话描述脱敏：只透传 identity + 租约判定，不含任何 input。 */
export function sanitizeExternalSessionDescriptor(descriptor: ExternalSessionDescriptor) {
  return {
    identity: {
      pid: descriptor.identity.pid,
      startTime: descriptor.identity.startTime,
      executable: descriptor.identity.executable,
      uid: descriptor.identity.uid,
      sourceEndpoint: descriptor.identity.sourceEndpoint,
      nativeSession: descriptor.identity.nativeSession,
    },
    exclusiveLease: descriptor.exclusiveLease,
    shared: descriptor.shared,
  };
}

/**
 * B15 外部实时接管 —— websocket RPC 会话处理器。
 *
 * discover 走 adapter 的进程枚举；list/attach/send/detach 复用 daemon 内存态 manager 的
 * 状态机与身份重核逻辑，不另造一套。send 的 input 只进入 manager 调用，不进日志/错误信息。
 */
export class ExternalSessionSession {
  private stopped = false;
  constructor(
    private readonly runtime: ExternalSessionRuntime | undefined,
    private readonly emit: (message: ExternalSessionOutboundMessage, source?: object) => void,
  ) {}

  dispatch(message: SessionInboundMessage, source?: object): Promise<void> | undefined {
    if (!message.type.startsWith("externalSession.")) return undefined;
    const inbound = ExternalSessionInboundSchema.parse(message);
    return this.respond(inbound, source);
  }

  private async respond(inbound: ExternalSessionInboundMessage, source?: object): Promise<void> {
    const response = await this.buildResponse(inbound);
    if (this.stopped) return;
    this.emit(ExternalSessionOutboundSchema.parse(response), source);
  }

  private runtimeOrThrow(): ExternalSessionRuntime {
    if (!this.runtime) throw new Error("External session service is unavailable");
    return this.runtime;
  }

  private async buildResponse(
    inbound: ExternalSessionInboundMessage,
  ): Promise<ExternalSessionOutboundMessage> {
    switch (inbound.type) {
      case "externalSession.discover.request": {
        const runtime = this.runtimeOrThrow();
        const processes = await runtime.adapter.listProcesses();
        const sessions = discoverExternalSessions(processes).map(sanitizeExternalSessionDescriptor);
        return {
          type: "externalSession.discover.response",
          payload: { requestId: inbound.requestId, sessions },
        };
      }
      case "externalSession.list.request": {
        const runtime = this.runtimeOrThrow();
        return {
          type: "externalSession.list.response",
          payload: {
            requestId: inbound.requestId,
            bindings: runtime.manager.list().map(sanitizeExternalSessionBinding),
          },
        };
      }
      case "externalSession.attach.request": {
        const runtime = this.runtimeOrThrow();
        const outcome = runtime.manager.attach({
          identity: inbound.identity,
          exclusiveLease: inbound.exclusiveLease,
          requireIsolation: inbound.requireIsolation,
          maxCursor: inbound.maxCursor,
          leaseTtlMs: inbound.leaseTtlMs,
        });
        return {
          type: "externalSession.attach.response",
          payload: {
            requestId: inbound.requestId,
            outcome: outcome.ok
              ? { ok: true, binding: sanitizeExternalSessionBinding(outcome.binding) }
              : { ok: false, reason: outcome.reason },
          },
        };
      }
      case "externalSession.send.request": {
        const runtime = this.runtimeOrThrow();
        const outcome = runtime.manager.send({
          bindingId: inbound.bindingId,
          input: inbound.input,
          expectedGeneration: inbound.expectedGeneration,
          expectedCursor: inbound.expectedCursor,
          snapshot: inbound.snapshot,
        });
        if (!outcome.ok) {
          return {
            type: "externalSession.send.response",
            payload: {
              requestId: inbound.requestId,
              outcome: { ok: false, reason: outcome.reason },
            },
          };
        }
        if (outcome.binding.sourceEndpoint === null) {
          return {
            type: "externalSession.send.response",
            payload: {
              requestId: inbound.requestId,
              outcome: { ok: false, reason: "endpoint-missing" },
            },
          };
        }
        // manager.send 已做状态机校验并递增 generation/cursor；此处写真实 tty 为 best-effort：
        // 写失败不回滚已递增的 generation（互斥前进，避免旧 generation 重放进入新进程）。
        // input 内容绝不进日志与错误信息。
        try {
          await runtime.adapter.sendInput(outcome.binding.sourceEndpoint, inbound.input);
        } catch {
          return {
            type: "externalSession.send.response",
            payload: {
              requestId: inbound.requestId,
              outcome: { ok: false, reason: "send-input-failed" },
            },
          };
        }
        return {
          type: "externalSession.send.response",
          payload: {
            requestId: inbound.requestId,
            outcome: { ok: true, binding: sanitizeExternalSessionBinding(outcome.binding) },
          },
        };
      }
      case "externalSession.detach.request": {
        const runtime = this.runtimeOrThrow();
        return {
          type: "externalSession.detach.response",
          payload: {
            requestId: inbound.requestId,
            detached: runtime.manager.detach(inbound.bindingId),
          },
        };
      }
    }
  }

  stop(): void {
    this.stopped = true;
  }
}
