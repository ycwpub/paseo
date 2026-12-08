import type { LarkCardAction, LarkCardActionResult } from "./lark-transport-types.js";

/** 卡片回调处理器：接收 botId 与回调 action，返回用户可见的 toast 结果。 */
export type LarkCardActionHandler = (
  botId: string,
  action: LarkCardAction,
) => Promise<LarkCardActionResult>;

export interface LarkCardCallbackRouterHandlers {
  recovery?: LarkCardActionHandler | null;
  interactions: LarkCardActionHandler;
  answer?: LarkCardActionHandler | null;
  handoff?: LarkCardActionHandler | null;
  dispatch?: LarkCardActionHandler | null;
  voice?: LarkCardActionHandler | null;
}

/** 按 action.value.kind 命名空间将卡片回调路由到对应功能处理器。 */
export class LarkCardCallbackRouter {
  constructor(private readonly handlers: LarkCardCallbackRouterHandlers) {}

  handleAction(botId: string, action: LarkCardAction): Promise<LarkCardActionResult> {
    const kind = action.value.kind;
    if (kind === "paseo_recovery" && this.handlers.recovery)
      return this.handlers.recovery(botId, action);
    if (kind === "paseo_answer" && this.handlers.answer) return this.handlers.answer(botId, action);
    if (kind === "paseo_handoff" && this.handlers.handoff)
      return this.handlers.handoff(botId, action);
    if (kind === "paseo_dispatch" && this.handlers.dispatch)
      return this.handlers.dispatch(botId, action);
    if (kind === "paseo_voice" && this.handlers.voice) return this.handlers.voice(botId, action);
    return this.handlers.interactions(botId, action);
  }
}
