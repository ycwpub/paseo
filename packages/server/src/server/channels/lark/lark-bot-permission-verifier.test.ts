import pino from "pino";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { LarkBotApplicationRequirements } from "@getpaseo/protocol/channel/lark/rpc-schemas";
import {
  findMissingLarkBotPermissions,
  verifyLarkBotApplicationPermissions,
} from "./lark-bot-permission-verifier.js";

const sdk = vi.hoisted(() => ({ list: vi.fn(), options: vi.fn() }));
vi.mock("@larksuiteoapi/node-sdk", () => ({
  Domain: { Feishu: "feishu", Lark: "lark" },
  Client: class {
    application = { v6: { scope: { list: sdk.list } } };
    constructor(options: unknown) {
      sdk.options(options);
    }
  },
}));

const requirements: LarkBotApplicationRequirements = {
  tenantScopes: ["cardkit:card:write", "im:message.p2p_msg:readonly", "im:chat.members:read"],
  userScopes: ["im:message:readonly", "im:chat:read"],
  events: [],
  callbacks: [],
};
const granted = (
  scope_name: string,
  scope_type: "tenant" | "user" = "tenant",
  grant_status = 1,
) => ({
  scope_name,
  scope_type,
  grant_status,
});
const fullGrants = [
  ...requirements.tenantScopes.map((scope) => granted(scope)),
  ...requirements.userScopes.map((scope) => granted(scope, "user")),
];
const config = {
  appId: "cli_test",
  appSecret: "super_secret_do_not_log",
  domain: "feishu" as const,
};

describe("Lark bot permission verification", () => {
  beforeEach(() => vi.clearAllMocks());

  test("accepts a complete granted list", () => {
    expect(findMissingLarkBotPermissions(fullGrants, requirements)).toEqual({
      tenantScopes: [],
      userScopes: [],
    });
  });

  test("chat search permission does not authorize member reads for either identity", () => {
    expect(
      findMissingLarkBotPermissions([granted("im:chat:read"), granted("im:chat:read", "user")], {
        ...requirements,
        tenantScopes: ["im:chat.members:read"],
        userScopes: ["im:chat.members:read"],
      }),
    ).toEqual({
      tenantScopes: ["im:chat.members:read"],
      userScopes: ["im:chat.members:read"],
    });
  });

  test("separates identities and rejects pending or denied permissions", () => {
    expect(
      findMissingLarkBotPermissions(
        [
          granted("cardkit:card:write", "user"),
          granted("im:message.p2p_msg:readonly", "tenant", 0),
          granted("im:chat.members:read", "tenant", 2),
          granted("im:message:readonly", "tenant"),
          granted("im:chat:read", "user"),
        ],
        requirements,
      ),
    ).toEqual({
      tenantScopes: requirements.tenantScopes,
      userScopes: ["im:message:readonly"],
    });
  });

  test("accepts only documented alternatives with the same identity", () => {
    expect(
      findMissingLarkBotPermissions(
        [
          granted("cardkit:card:write"),
          granted("im:message.p2p_msg"),
          granted("im:chat:readonly"),
          granted("im:message", "user"),
          granted("im:chat", "user"),
        ],
        requirements,
      ),
    ).toEqual({ tenantScopes: [], userScopes: [] });
    expect(
      findMissingLarkBotPermissions([granted("im:message"), granted("im:chat")], {
        ...requirements,
        tenantScopes: [],
        userScopes: requirements.userScopes,
      }).userScopes,
    ).toEqual(requirements.userScopes);
  });

  test("old chat scope covers chat metadata and members but unrelated broad scopes do not", () => {
    const required = {
      ...requirements,
      tenantScopes: ["im:chat:read", "im:chat.members:read", "base:record:read"],
      userScopes: [],
    };
    expect(
      findMissingLarkBotPermissions([granted("im:chat"), granted("bitable:app")], required)
        .tenantScopes,
    ).toEqual(["base:record:read"]);
  });

  test("queries the official application scope endpoint with the configured bot", async () => {
    sdk.list.mockResolvedValue({ code: 0, data: { scopes: fullGrants } });
    await expect(verifyLarkBotApplicationPermissions(config, requirements)).resolves.toEqual({
      tenantScopes: [],
      userScopes: [],
    });
    expect(sdk.list).toHaveBeenCalledWith({});
    expect(sdk.options).toHaveBeenCalledWith(
      expect.objectContaining({
        appId: config.appId,
        appSecret: config.appSecret,
        domain: "feishu",
      }),
    );
  });

  test("uses Lark international domain when configured", async () => {
    sdk.list.mockResolvedValue({ code: 0, data: { scopes: fullGrants } });
    await verifyLarkBotApplicationPermissions({ ...config, domain: "lark" }, requirements);
    expect(sdk.options).toHaveBeenCalledWith(expect.objectContaining({ domain: "lark" }));
  });

  test("reports exact missing scope names without accepting a successful empty response", async () => {
    sdk.list.mockResolvedValue({ code: 0, data: { scopes: [] } });
    await expect(verifyLarkBotApplicationPermissions(config, requirements)).rejects.toThrow(
      "im:message.p2p_msg:readonly",
    );
  });

  test.each([
    { code: 99991672, msg: "raw_secret_should_never_appear" },
    { code: 0 },
    { code: 0, data: { scopes: null } },
    { code: 0, data: { scopes: [{ scope_name: "im:chat:read" }] } },
  ])("fails closed for unsuccessful or malformed scope data: %j", async (response) => {
    sdk.list.mockResolvedValue(response);
    await expect(verifyLarkBotApplicationPermissions(config, requirements)).rejects.toThrow(
      "无法核验飞书机器人获批权限",
    );
  });

  test("does not expose SDK request secrets in errors or logs", async () => {
    const logs: string[] = [];
    const logger = pino({}, { write: (line) => logs.push(line) });
    sdk.list.mockImplementation(async () => {
      const options = sdk.options.mock.calls[0]![0];
      options.logger.error({ headers: { Authorization: "Bearer raw_token_should_never_appear" } });
      throw new Error("raw_secret_should_never_appear");
    });
    await expect(verifyLarkBotApplicationPermissions(config, requirements, logger)).rejects.toThrow(
      "无法核验飞书机器人获批权限",
    );
    expect(logs.join("")).not.toMatch(/raw_token|raw_secret|super_secret/);
  });
});
