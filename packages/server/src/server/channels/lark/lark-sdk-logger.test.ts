import { describe, expect, it } from "vitest";
import pino from "pino";
import {
  createLarkSdkLogger,
  safeLarkTransportError,
  isDefinitiveLarkInvalidChatError,
} from "./lark-sdk-logger.js";
import { LarkSdkTransport } from "./lark-sdk-transport.js";

describe("Lark SDK logging isolation", () => {
  it.each([
    [99991679, "用户身份", "重新授权"],
    [99991672, "机器人身份", "审批"],
  ] as const)(
    "preserves safe member-read permission recovery for code %s",
    (code, identity, action) => {
      const raw = {
        response: {
          status: 400,
          data: {
            code,
            msg: "PRIVATE SECRET [im:chat:readonly, im:chat, im:chat.group_info:readonly, im:chat.members:read] Bearer TOKEN",
          },
          headers: { authorization: "Bearer TOKEN" },
        },
      };
      const error = safeLarkTransportError(safeLarkTransportError(raw));
      expect(error.message).toContain("im:chat.members:read");
      expect(error.message).toContain(identity);
      expect(error.message).toContain(action);
      expect(JSON.stringify(error)).not.toMatch(/PRIVATE|SECRET|TOKEN|authorization/);
      expect(error).not.toHaveProperty("cause");
    },
  );

  it("does not copy undeclared scopes or classify unrelated failures as permission failures", () => {
    const permission = safeLarkTransportError({
      response: { data: { code: 99991679, msg: "SECRET secret:scope im:chat.members:read_extra" } },
    });
    expect(permission.message).not.toMatch(/SECRET|secret:scope|read_extra|im:chat.members:read/);
    const unrelated = safeLarkTransportError({
      response: { status: 503, data: { code: 230002, msg: "SECRET im:chat.members:read" } },
    });
    expect(unrelated.message).not.toMatch(/SECRET|im:chat.members:read|权限不足|重新授权/);
  });

  it.each([
    ["invalid chat_id PRIVATE SECRET", true],
    ["chat does not exist PRIVATE SECRET", true],
    ["identity outside chat PRIVATE SECRET", false],
    ["invalid chat_id or no user authority PRIVATE SECRET", false],
    ["permission denied PRIVATE SECRET", false],
  ] as const)(
    "classifies definitive invalid chats across the SDK boundary: %s",
    async (msg, expected) => {
      const transport = new LarkSdkTransport({
        request: async () => ({ code: 230002, msg }),
      } as unknown as ConstructorParameters<typeof LarkSdkTransport>[0]);
      const error = await transport
        .send({
          chatId: "oc_cached",
          msgType: "text",
          content: '{"text":"hi"}',
        })
        .catch((caught: unknown) => caught);
      expect(isDefinitiveLarkInvalidChatError(error)).toBe(expected);
      expect(isDefinitiveLarkInvalidChatError(safeLarkTransportError(error))).toBe(expected);
      expect(JSON.stringify(error)).not.toContain("SECRET");
      expect(error).not.toHaveProperty("cause");
    },
  );

  it("preserves safe DNS diagnostics through repeated SDK and adapter wrapping", () => {
    const raw = Object.assign(new Error("getaddrinfo ENOTFOUND secret-host Bearer SECRET"), {
      code: "ENOTFOUND",
      config: { data: "private prompt" },
    });
    const error = safeLarkTransportError(safeLarkTransportError(raw));
    expect(error).toMatchObject({ transportCode: "ENOTFOUND", httpStatus: null, code: null });
    expect(error.message).toContain("DNS");
    expect(error.message).toContain("ENOTFOUND");
    expect(error.message).not.toContain("secret-host");
    expect(JSON.stringify(error)).not.toContain("SECRET");
    expect(error.cause).toBeUndefined();
  });

  it("keeps safe HTTP status and log ID but excludes response messages", () => {
    const error = safeLarkTransportError({
      response: {
        status: 503,
        data: { msg: "private prompt" },
        headers: { "x-tt-logid": "log-123", authorization: "Bearer SECRET" },
      },
    });
    expect(error).toMatchObject({ httpStatus: 503, logId: "log-123" });
    expect(error.message).toContain("HTTP 503");
    expect(error.message).not.toContain("private prompt");
    expect(JSON.stringify(error)).not.toContain("SECRET");
  });

  it("only logs numeric summaries, never SDK strings, payloads, headers or errors", () => {
    const lines: string[] = [];
    const logger = pino({ level: "trace" }, { write: (line) => lines.push(line) });
    const sdk = createLarkSdkLogger(logger);
    const unsafe = {
      code: 429,
      status: 503,
      msg: "private prompt",
      Authorization: "Bearer SECRET",
      config: { data: "question body", headers: { Authorization: "Bearer SECRET" } },
    };
    sdk.error("request failed Bearer SECRET", unsafe, new Error("private prompt"));
    sdk.debug("private prompt", unsafe);
    sdk.info("Bearer SECRET", unsafe);
    sdk.warn(unsafe);
    sdk.trace(unsafe);
    const output = lines.join("");
    expect(output).not.toContain("SECRET");
    expect(output).not.toContain("private prompt");
    expect(output).not.toContain("question body");
    expect(output).not.toContain("Authorization");
    expect(JSON.parse(lines[0]!)).toMatchObject({ code: 429, status: 503, msg: "Lark SDK event" });
  });
});
