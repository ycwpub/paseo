import { describe, expect, it, vi } from "vitest";
import { LarkCardCallbackRouter } from "./lark-card-callback-router.js";
import type { LarkCardAction, LarkCardActionResult } from "./lark-transport-types.js";

type Handler = (botId: string, action: LarkCardAction) => Promise<LarkCardActionResult>;

function action(kind: string): LarkCardAction {
  return {
    appId: "app",
    chatId: "chat",
    userOpenId: "ou-user",
    messageId: "msg",
    value: { kind },
    formValue: {},
  };
}

function handler(content: string): Handler {
  return vi.fn(async () => ({ toast: { type: "success", content } }));
}

describe("LarkCardCallbackRouter", () => {
  it("routes paseo_recovery to the recovery handler", async () => {
    const recovery = handler("recovery");
    const interactions = handler("interactions");
    const answer = handler("answer");
    const router = new LarkCardCallbackRouter({ recovery, interactions, answer });
    const event = action("paseo_recovery");
    await router.handleAction("bot", event);
    expect(recovery).toHaveBeenCalledExactlyOnceWith("bot", event);
    expect(interactions).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
  });

  it("routes paseo_answer to the answer handler", async () => {
    const recovery = handler("recovery");
    const interactions = handler("interactions");
    const answer = handler("answer");
    const router = new LarkCardCallbackRouter({ recovery, interactions, answer });
    const event = action("paseo_answer");
    await router.handleAction("bot", event);
    expect(answer).toHaveBeenCalledExactlyOnceWith("bot", event);
    expect(interactions).not.toHaveBeenCalled();
    expect(recovery).not.toHaveBeenCalled();
  });

  it("keeps paseo_permission on the interactions fallthrough", async () => {
    const recovery = handler("recovery");
    const interactions = handler("interactions");
    const answer = handler("answer");
    const router = new LarkCardCallbackRouter({ recovery, interactions, answer });
    const event = action("paseo_permission");
    await router.handleAction("bot", event);
    expect(interactions).toHaveBeenCalledExactlyOnceWith("bot", event);
    expect(recovery).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
  });

  it("falls through unknown kinds to interactions", async () => {
    const recovery = handler("recovery");
    const interactions = handler("interactions");
    const answer = handler("answer");
    const router = new LarkCardCallbackRouter({ recovery, interactions, answer });
    const event = action("paseo_unknown");
    await router.handleAction("bot", event);
    expect(interactions).toHaveBeenCalledExactlyOnceWith("bot", event);
  });

  it("falls through paseo_recovery to interactions when recovery is absent", async () => {
    const interactions = handler("interactions");
    const answer = handler("answer");
    const router = new LarkCardCallbackRouter({ interactions, answer });
    const event = action("paseo_recovery");
    await router.handleAction("bot", event);
    expect(interactions).toHaveBeenCalledExactlyOnceWith("bot", event);
    expect(answer).not.toHaveBeenCalled();
  });

  it("falls through paseo_answer to interactions when answer is absent", async () => {
    const recovery = handler("recovery");
    const interactions = handler("interactions");
    const router = new LarkCardCallbackRouter({ recovery, interactions });
    const event = action("paseo_answer");
    await router.handleAction("bot", event);
    expect(interactions).toHaveBeenCalledExactlyOnceWith("bot", event);
    expect(recovery).not.toHaveBeenCalled();
  });

  it("routes paseo_handoff to the handoff handler", async () => {
    const recovery = handler("recovery");
    const interactions = handler("interactions");
    const answer = handler("answer");
    const handoff = handler("handoff");
    const router = new LarkCardCallbackRouter({ recovery, interactions, answer, handoff });
    const event = action("paseo_handoff");
    await router.handleAction("bot", event);
    expect(handoff).toHaveBeenCalledExactlyOnceWith("bot", event);
    expect(interactions).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
    expect(recovery).not.toHaveBeenCalled();
  });

  it("falls through paseo_handoff to interactions when handoff is absent", async () => {
    const recovery = handler("recovery");
    const interactions = handler("interactions");
    const answer = handler("answer");
    const router = new LarkCardCallbackRouter({ recovery, interactions, answer });
    const event = action("paseo_handoff");
    await router.handleAction("bot", event);
    expect(interactions).toHaveBeenCalledExactlyOnceWith("bot", event);
    expect(answer).not.toHaveBeenCalled();
    expect(recovery).not.toHaveBeenCalled();
  });

  it("routes paseo_dispatch to the dispatch handler", async () => {
    const recovery = handler("recovery");
    const interactions = handler("interactions");
    const answer = handler("answer");
    const dispatch = handler("dispatch");
    const router = new LarkCardCallbackRouter({ recovery, interactions, answer, dispatch });
    const event = action("paseo_dispatch");
    await router.handleAction("bot", event);
    expect(dispatch).toHaveBeenCalledExactlyOnceWith("bot", event);
    expect(interactions).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
    expect(recovery).not.toHaveBeenCalled();
  });

  it("falls through paseo_dispatch to interactions when dispatch is absent", async () => {
    const recovery = handler("recovery");
    const interactions = handler("interactions");
    const answer = handler("answer");
    const router = new LarkCardCallbackRouter({ recovery, interactions, answer });
    const event = action("paseo_dispatch");
    await router.handleAction("bot", event);
    expect(interactions).toHaveBeenCalledExactlyOnceWith("bot", event);
    expect(answer).not.toHaveBeenCalled();
    expect(recovery).not.toHaveBeenCalled();
  });

  it("routes paseo_voice to the voice handler", async () => {
    const recovery = handler("recovery");
    const interactions = handler("interactions");
    const answer = handler("answer");
    const voice = handler("voice");
    const router = new LarkCardCallbackRouter({ recovery, interactions, answer, voice });
    const event = action("paseo_voice");
    await router.handleAction("bot", event);
    expect(voice).toHaveBeenCalledExactlyOnceWith("bot", event);
    expect(interactions).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
    expect(recovery).not.toHaveBeenCalled();
  });

  it("falls through paseo_voice to interactions when voice is absent", async () => {
    const recovery = handler("recovery");
    const interactions = handler("interactions");
    const answer = handler("answer");
    const router = new LarkCardCallbackRouter({ recovery, interactions, answer });
    const event = action("paseo_voice");
    await router.handleAction("bot", event);
    expect(interactions).toHaveBeenCalledExactlyOnceWith("bot", event);
    expect(answer).not.toHaveBeenCalled();
    expect(recovery).not.toHaveBeenCalled();
  });
});
