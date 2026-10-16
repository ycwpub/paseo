import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sessionSource = readFileSync(new URL("../session.ts", import.meta.url), "utf8");
const bootstrapSource = readFileSync(new URL("../bootstrap.ts", import.meta.url), "utf8");
const websocketSource = readFileSync(new URL("../websocket-server.ts", import.meta.url), "utf8");

describe("Agent conversation sharing wiring", () => {
  it("routes create and delete requests through the Agent share Session", () => {
    expect(sessionSource).toContain("this.dispatchAgentShareMessage(msg)");
    expect(sessionSource).toContain('case "agent.share.create.request"');
    expect(sessionSource).toContain('case "agent.share.delete.request"');
  });

  it("mounts public read-only routes before daemon bearer authentication", () => {
    const routesIndex = bootstrapSource.indexOf("mountAgentShareRoutes(");
    const authIndex = bootstrapSource.indexOf("createRequireBearerMiddleware(");
    expect(routesIndex).toBeGreaterThan(0);
    expect(authIndex).toBeGreaterThan(routesIndex);
  });

  it("advertises the optional capability", () => {
    expect(websocketSource).toContain("agentConversationSharing: true");
  });
});
