import pino from "pino";
import { describe, expect, test, vi } from "vitest";
import type { LarkSubstituteMode } from "@getpaseo/protocol/messages";

import type { LarkChannelService } from "./lark-channel-service.js";
import { LarkChannelSession } from "./lark-channel-session.js";

const mode = {
  id: "mode-1",
  name: "oncall处理",
  enabled: true,
  botId: "bot-1",
} as LarkSubstituteMode;

describe("Lark substitute session handler", () => {
  test("refreshes substitute modes from storage into memory", async () => {
    const refreshSubstituteModes = vi.fn(async () => [mode]);
    const service = {
      refreshSubstituteModes,
      listSubstituteModes: vi.fn(async () => [mode]),
    } as unknown as LarkChannelService;
    const emit = vi.fn();
    const session = new LarkChannelSession({
      host: { emit },
      service,
      logger: pino({ level: "silent" }),
    });

    await session.handleRequest({
      type: "channel.lark.substitute.refresh.request",
      requestId: "refresh",
    });

    expect(refreshSubstituteModes).toHaveBeenCalledOnce();
    expect(emit).toHaveBeenCalledWith({
      type: "channel.lark.substitute.refresh.response",
      payload: { requestId: "refresh", modes: [mode], error: null },
    });
  });
});
