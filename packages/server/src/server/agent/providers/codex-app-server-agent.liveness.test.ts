import { afterEach, describe, expect, it } from "vitest";
import { CodexAppServerAgentSession } from "./codex-app-server-agent.js";
import { createFakeCodexAppServer } from "./codex/test-utils/fake-app-server.js";
import { createConfig } from "./codex/test-utils/session-fixtures.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import type { AgentStreamEvent } from "../agent-sdk-types.js";

const sessions: CodexAppServerAgentSession[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close()));
});
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
async function setup() {
  const app = createFakeCodexAppServer({
    "thread/loaded/list": () => ({ data: ["thread-1"] }),
    "turn/start": () => ({ turn: { id: "native-1" } }),
  });
  const session = new CodexAppServerAgentSession(
    createConfig(),
    null,
    createTestLogger(),
    async () => app.child,
  );
  sessions.push(session);
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  const { turnId } = await session.startTurn("local controlled fixture");
  app.startsTurn({ threadId: "thread-1", turnId: "native-1" });
  await tick();
  return { app, events, turnId };
}
describe("Codex actual provider native wait ownership", () => {
  it.each(["serverOverloaded", "rateLimitExceeded"])(
    "projects owned %s without terminal fabrication",
    async (code) => {
      const f = await setup();
      f.app.child.stdout.write(
        `${JSON.stringify({
          method: "error",
          params: {
            threadId: "thread-1",
            turnId: "native-1",
            willRetry: true,
            error: { message: "opaque", codexErrorInfo: code, additionalDetails: "not evidence" },
          },
        })}\n`,
      );
      await tick();
      expect(f.events.at(-1)).toMatchObject({
        type: "timeline",
        turnId: f.turnId,
        providerWait: { subtype: code === "serverOverloaded" ? "capacity" : "limit", code },
      });
      expect(f.events.some((event) => event.type === "turn_failed")).toBe(false);
    },
  );
  it.each([
    { threadId: "foreign", turnId: "native-1" },
    { threadId: "thread-1", turnId: "foreign" },
    { threadId: "thread-1" },
    { turnId: "native-1" },
  ])("does not project capacity from missing or foreign owner %j", async (ids) => {
    const f = await setup();
    f.app.child.stdout.write(
      `${JSON.stringify({
        method: "error",
        params: {
          ...ids,
          willRetry: true,
          error: { message: "retry", codexErrorInfo: "serverOverloaded", additionalDetails: null },
        },
      })}\n`,
    );
    await tick();
    expect(
      f.events.filter((event) => event.type === "timeline" && event.providerWait),
    ).toHaveLength(0);
  });
});
