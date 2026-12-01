import { describe, expect, it, vi } from "vitest";
import { LarkInteractionService } from "./lark-interaction-service.js";
import type { AgentPermissionRequest } from "../../agent/agent-sdk-types.js";
import type { LarkCardAction } from "./lark-transport-types.js";

const request: AgentPermissionRequest = {
  id: "req-1",
  provider: "claude",
  kind: "tool",
  name: "Run tool",
  actions: [
    { id: "once", label: "Allow once", behavior: "allow" },
    { id: "no", label: "Deny", behavior: "deny" },
  ],
};
const binding = {
  botId: "bot-1",
  appId: "app-1",
  chatId: "chat-1",
  userOpenId: "ou-1",
  agentId: "agent-1",
};
function harness() {
  let now = 1000;
  let pending = [request];
  let card: unknown;
  const respond = vi.fn(async (_agent: string, _request: string, _response: unknown) => {});
  const service = new LarkInteractionService({
    now: () => now,
    ttlMs: 100,
    getPending: () => pending,
    respond,
    send: async (_binding, value) => {
      card = value;
      return { messageId: "om-card", threadId: null };
    },
  });
  return {
    service,
    respond,
    setNow: (value: number) => {
      now = value;
    },
    setPending: (value: AgentPermissionRequest[]) => {
      pending = value;
    },
    action: (): LarkCardAction => {
      const value = JSON.parse(JSON.stringify(card)).body.elements[1].columns[0].elements[0]
        .behaviors[0].value;
      return {
        appId: binding.appId,
        chatId: binding.chatId,
        userOpenId: binding.userOpenId,
        messageId: "om-card",
        value,
        formValue: {},
      };
    },
    card: () => JSON.parse(JSON.stringify(card)),
  };
}

describe("Lark permission and question interactions", () => {
  it("maps a button to the SAME pending request and selected action with concurrent single consumption", async () => {
    const h = harness();
    await h.service.publish(binding, request);
    const action = h.action();
    const results = await Promise.all([
      h.service.handleAction(binding.botId, action),
      h.service.handleAction(binding.botId, action),
    ]);
    expect(results.map((result) => result.toast.type)).toEqual(["success", "info"]);
    expect(h.respond).toHaveBeenCalledExactlyOnceWith("agent-1", "req-1", {
      behavior: "allow",
      selectedActionId: "once",
    });
  });

  it.each(["bot", "app", "chat", "user", "nonce", "request", "message", "action"])(
    "rejects mismatched %s without consuming the valid action",
    async (field) => {
      const h = harness();
      await h.service.publish(binding, request);
      const valid = h.action();
      const action = { ...valid, value: { ...valid.value } };
      const fields = {
        app: "appId",
        chat: "chatId",
        user: "userOpenId",
        message: "messageId",
      } as const;
      if (field in fields) action[fields[field as keyof typeof fields]] = "other";
      if (field === "nonce") action.value.nonce = "other";
      if (field === "request") action.value.requestId = "other";
      if (field === "action") action.value.actionId = "other";
      const result = await h.service.handleAction(
        field === "bot" ? "bot-other" : binding.botId,
        action,
      );
      expect(result.toast.type).toBe("error");
      expect(h.respond).not.toHaveBeenCalled();
      expect((await h.service.handleAction(binding.botId, valid)).toast.type).toBe("success");
    },
  );

  it("expires at TTL and rejects a resolved request", async () => {
    const h = harness();
    await h.service.publish(binding, request);
    const action = h.action();
    h.setNow(1100);
    expect((await h.service.handleAction(binding.botId, action)).toast.type).toBe("error");
    h.setNow(1000);
    const h2 = harness();
    await h2.service.publish(binding, request);
    h2.setPending([]);
    expect((await h2.service.handleAction(binding.botId, h2.action())).toast.type).toBe("error");
    expect(h.respond).not.toHaveBeenCalled();
    expect(h2.respond).not.toHaveBeenCalled();
  });

  it("deduplicates publish, invalidates resolved/closed bots, and never consumes again after response failure", async () => {
    const h = harness();
    await h.service.publish(binding, request);
    const first = h.action();
    await h.service.publish(binding, request);
    expect(h.action().value.nonce).toBe(first.value.nonce);
    h.respond.mockRejectedValue(new Error("unknown provider result"));
    expect((await h.service.handleAction(binding.botId, first)).toast.type).toBe("error");
    await h.service.handleAction(binding.botId, first);
    expect(h.respond).toHaveBeenCalledTimes(1);
    h.service.closeBot(binding.botId);
    expect((await h.service.handleAction(binding.botId, first)).toast.type).toBe("error");
  });

  it("builds question form fields and maps answers to provider input, never a new prompt", async () => {
    const h = harness();
    const question: AgentPermissionRequest = {
      ...request,
      kind: "question",
      actions: undefined,
      input: {
        questions: [
          {
            header: "Decision",
            question: "Continue?",
            options: [{ label: "Yes" }, { label: "No" }],
          },
          { header: "Comment", question: "Why?" },
        ],
      },
    };
    h.setPending([question]);
    await h.service.publish(binding, question);
    const form = h.card().body.elements[1];
    expect(form.tag).toBe("form");
    const value = form.elements[form.elements.length - 1].behaviors[0].value;
    const action: LarkCardAction = {
      appId: binding.appId,
      chatId: binding.chatId,
      userOpenId: binding.userOpenId,
      messageId: "om-card",
      value,
      formValue: { q0: "Yes", q1: "because" },
    };
    expect(
      (await h.service.handleAction(binding.botId, { ...action, formValue: { q0: "forged" } }))
        .toast.type,
    ).toBe("error");
    expect(h.respond).not.toHaveBeenCalled();
    expect((await h.service.handleAction(binding.botId, action)).toast.type).toBe("success");
    expect(h.respond).toHaveBeenCalledExactlyOnceWith("agent-1", "req-1", {
      behavior: "allow",
      selectedActionId: "allow",
      updatedInput: { ...question.input, answers: { Decision: "Yes", Comment: "because" } },
    });
  });

  it("never responds twice after an unknown provider outcome, nonce expiry, and rebinding", async () => {
    const h = harness();
    await h.service.publish(binding, request);
    h.respond.mockRejectedValue(new Error("unknown provider result"));
    await h.service.handleAction(binding.botId, h.action());
    h.setNow(1100);
    await h.service.publish(binding, request);
    await h.service.handleAction(binding.botId, h.action());
    h.service.closeBot(binding.botId);
    await h.service.publish({ ...binding, botId: "bot-2", appId: "app-2" }, request);
    await h.service.handleAction("bot-2", { ...h.action(), appId: "app-2" });
    expect(h.respond).toHaveBeenCalledTimes(1);
    h.setPending([{ ...request, id: "req-2" }]);
    await h.service.publish(binding, { ...request, id: "req-2" });
    h.respond.mockResolvedValue();
    expect((await h.service.handleAction(binding.botId, h.action())).toast.type).toBe("success");
    expect(h.respond).toHaveBeenCalledTimes(2);
  });

  it("serializes multi-select answers using the existing providers' string answer contract", async () => {
    const h = harness();
    const question: AgentPermissionRequest = {
      ...request,
      kind: "question",
      actions: undefined,
      input: {
        questions: [
          {
            header: "Choice",
            question: "Which?",
            multiSelect: true,
            options: [{ label: "A" }, { label: "B" }],
          },
        ],
      },
    };
    h.setPending([question]);
    await h.service.publish(binding, question);
    const form = h.card().body.elements[1];
    const value = form.elements[form.elements.length - 1].behaviors[0].value;
    await h.service.handleAction(binding.botId, {
      appId: binding.appId,
      chatId: binding.chatId,
      userOpenId: binding.userOpenId,
      messageId: "om-card",
      value,
      formValue: { q0: ["A", "B"] },
    });
    expect(h.respond.mock.calls[0]![2]).toMatchObject({
      updatedInput: { answers: { Choice: "A, B" } },
    });
  });

  it("consumes the original request only once across independently bound bots", async () => {
    const h = harness();
    await h.service.publish(binding, request);
    const first = h.action();
    await h.service.publish({ ...binding, botId: "bot-2", appId: "app-2" }, request);
    const second = { ...h.action(), appId: "app-2" };
    await Promise.all([
      h.service.handleAction(binding.botId, first),
      h.service.handleAction("bot-2", second),
    ]);
    expect(h.respond).toHaveBeenCalledTimes(1);
  });
});
