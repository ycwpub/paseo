import { describe, expect, it, vi } from "vitest";

import { projectFetch } from "./project-http-client.js";
import type { AuthorizeProjectCallInput } from "./project-call-authorizer.js";

describe("projectFetch", () => {
  it.each([
    [302, "POST", "GET"],
    [303, "PUT", "GET"],
    [307, "PUT", "PUT"],
    [308, "PUT", "PUT"],
  ])(
    "captures the body actually forwarded for a %s redirect",
    async (status, initialMethod, redirectedMethod) => {
      const authorize = vi.fn(async (_input: AuthorizeProjectCallInput) => ({
        allowed: true,
        reason: "all_layers_allowed" as const,
        matchedRuleId: null,
        enforcement: "managed" as const,
      }));
      const body = '{"name":"item","token":"private-token"}';
      const fetchImplementation = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response(null, {
            status,
            headers: { location: "/next?page=2&password=private-pass" },
          }),
        )
        .mockResolvedValueOnce(new Response("ok"));
      await projectFetch("http://example.com/start?page=1", {
        projectId: "project",
        source: "managed_http",
        method: initialMethod,
        body,
        headers: { "content-type": "application/json" },
        authorize,
        fetchImplementation,
      });
      expect(authorize.mock.calls[0]?.[0]).toMatchObject({
        request: { method: initialMethod },
        httpRequestContent: {
          query: "page=1",
          body: '{"name":"item","token":"[REDACTED]"}',
          bodyStatus: "captured",
          bodyBytes: Buffer.byteLength(body),
          redacted: true,
        },
      });
      expect(authorize.mock.calls[1]?.[0]).toMatchObject({
        request: { method: redirectedMethod },
        httpRequestContent: {
          query: "page=2&password=%5BREDACTED%5D",
          body: redirectedMethod === "GET" ? null : '{"name":"item","token":"[REDACTED]"}',
          bodyBytes: redirectedMethod === "GET" ? 0 : Buffer.byteLength(body),
          bodyStatus: redirectedMethod === "GET" ? "empty" : "captured",
        },
      });
      expect(fetchImplementation.mock.calls[0]?.[1]?.body).toBe(body);
      expect(fetchImplementation.mock.calls[1]?.[1]?.body).toBe(
        redirectedMethod === "GET" ? undefined : body,
      );
    },
  );

  it("does not issue a request when the Project denies its method and path", async () => {
    const fetchImplementation = vi.fn<typeof fetch>();
    const authorize = vi.fn(async () => {
      throw new Error("PROJECT_PERMISSION_DENIED");
    });

    await expect(
      projectFetch("https://api.example.com/private/jobs", {
        method: "POST",
        workspaceId: "workspace-a",
        source: "workflow",
        authorize,
        fetchImplementation,
      }),
    ).rejects.toThrow("PROJECT_PERMISSION_DENIED");
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("reauthorizes every redirect target before following it", async () => {
    const authorize = vi
      .fn()
      .mockResolvedValueOnce({
        allowed: true,
        reason: "matched_allow",
        matchedRuleId: "allow-first",
        enforcement: "managed",
      })
      .mockRejectedValueOnce(new Error("PROJECT_PERMISSION_DENIED"));
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "https://blocked.example.net/secret" },
      }),
    );

    await expect(
      projectFetch("https://allowed.example.com/start", {
        workspaceId: "workspace-a",
        source: "plugin",
        authorize,
        fetchImplementation,
      }),
    ).rejects.toThrow("PROJECT_PERMISSION_DENIED");
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
    expect(authorize).toHaveBeenNthCalledWith(2, {
      workspaceId: "workspace-a",
      source: "plugin",
      request: {
        kind: "http",
        url: "https://blocked.example.net/secret",
        method: "GET",
      },
      httpRequestContent: {
        query: "",
        body: null,
        contentType: null,
        bodyBytes: 0,
        bodyStatus: "empty",
        truncated: false,
        redacted: false,
      },
    });
  });
});
