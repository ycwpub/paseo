import { describe, expect, it, vi } from "vitest";
import pino from "pino";
import { OfficialLarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";

const sdk = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@larksuiteoapi/node-sdk", () => ({
  withUserAccessToken: (token: string) => ({ userAccessToken: token }),
  Domain: { Feishu: "https://open.feishu.cn", Lark: "https://open.larksuite.com" },
  AppType: { SelfBuild: 0 },
  defaultHttpInstance: {},
  Client: class {
    domain = "https://open.feishu.cn";
    request = sdk.request;
  },
}));

describe("Lark directory search request contract", () => {
  it("uses a string page_size required by the SearchUserForm API", async () => {
    sdk.request.mockImplementation(async (input) =>
      typeof input.data.page_size === "string"
        ? { code: 0, data: { users: [{ open_id: "ou_self", name: "Test User" }] } }
        : {
            code: 10003,
            msg: "json: cannot unmarshal number into Go struct field SearchUserForm.page_size of type string",
          },
    );
    const adapter = new OfficialLarkChannelClientAdapter({ logger: pino({ level: "silent" }) });
    const config = {
      appId: "app",
      appSecret: "secret",
      domain: "feishu",
    } as StoredLarkChannelConfig;
    await expect(adapter.searchUsers(config, "Test User", "user-token")).resolves.toEqual([
      { openId: "ou_self", displayName: "Test User", email: null },
    ]);
    expect(sdk.request).toHaveBeenCalledWith(
      {
        method: "POST",
        url: "https://open.feishu.cn/open-apis/search/v1/user",
        data: { query: "Test User", page_size: "20" },
      },
      { userAccessToken: "user-token" },
    );
  });
});
