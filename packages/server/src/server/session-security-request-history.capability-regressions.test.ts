import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sessionSource = readFileSync(new URL("./session.ts", import.meta.url), "utf8");
const websocketSource = readFileSync(new URL("./websocket-server.ts", import.meta.url), "utf8");

describe("security request history Session integration", () => {
  it("routes both request types through the focused Session handler", () => {
    expect(sessionSource).toContain("this.dispatchSecurityRequestHistoryMessage(msg)");
    expect(sessionSource).toContain('case "security.request_history.list.request"');
    expect(sessionSource).toContain('case "security.request_history.delete.request"');
    expect(sessionSource).toContain("this.securityRequestHistorySession.handleList(msg)");
    expect(sessionSource).toContain("this.securityRequestHistorySession.handleDelete(msg)");
  });

  it("advertises the optional capability", () => {
    expect(websocketSource).toContain("securityRequestHistory: true");
  });
});
