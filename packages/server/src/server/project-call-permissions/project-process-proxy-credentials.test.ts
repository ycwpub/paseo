import { describe, expect, it } from "vitest";
import { ProjectProcessProxyCredentials } from "./project-process-proxy-credentials.js";

describe("daemon-scoped process proxy credentials", () => {
  it("preserves Project identity without an entry cache", () => {
    const credentials = new ProjectProcessProxyCredentials();
    const context = { workspaceId: "workspace-a", source: "terminal_process" };
    expect(credentials.resolve(credentials.issue(context))).toEqual(context);
  });

  it("rejects modified identities and credentials issued by another daemon", () => {
    const credentials = new ProjectProcessProxyCredentials();
    const token = credentials.issue({ projectId: "project-a", source: "agent_process" });
    const payload = Buffer.from(
      JSON.stringify({ projectId: "project-b", source: "agent_process" }),
    ).toString("base64url");
    expect(credentials.resolve(`process_${payload}_${token.slice(-43)}`)).toBeNull();
    expect(new ProjectProcessProxyCredentials().resolve(token)).toBeNull();
    expect(credentials.resolve("process_invalid")).toBeNull();
  });

  it("requires exactly one bounded Project identity", () => {
    const credentials = new ProjectProcessProxyCredentials();
    expect(() => credentials.issue({ source: "unscoped" })).toThrow();
    expect(() =>
      credentials.issue({ projectId: "a", workspaceId: "b", source: "agent" }),
    ).toThrow();
    expect(() => credentials.issue({ projectId: "a".repeat(3000), source: "agent" })).toThrow();
  });
});
