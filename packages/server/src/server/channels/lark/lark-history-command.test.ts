import { mkdtemp, readFile, rm, stat, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import pino from "pino";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { LarkChannelStore } from "./lark-channel-store.js";
import { runLocalLarkHistory } from "./lark-history-command.js";
import { LarkInvocationContextStore } from "./lark-invocation-context.js";
import type { LarkHistoryTransport } from "./lark-invocation-history.js";
import { issueAgentLocalIdentityCredential } from "../../agent/agent-local-identity.js";
import { LarkUserOAuthStore, type StoredLarkUserOAuthCredential } from "./lark-user-oauth-store.js";

const sdk = vi.hoisted(() => ({
  clients: [] as Record<string, unknown>[],
  userInfo: vi.fn(),
  refresh: vi.fn(),
  request: vi.fn(),
  resource: vi.fn(),
}));
vi.mock("@larksuiteoapi/node-sdk", () => ({
  Domain: { Feishu: "feishu", Lark: "lark" },
  AppType: { SelfBuild: 0 },
  withUserAccessToken: (token: string) => ({ userAccessToken: token }),
  defaultHttpInstance: { request: vi.fn() },
  Client: class {
    request = sdk.request;
    im = { v1: { messageResource: { get: sdk.resource } } };
    authen = { v1: { userInfo: { get: sdk.userInfo } } };
    accessToken = { refresh: sdk.refresh };
    constructor(options: Record<string, unknown>) {
      sdk.clients.push(options);
    }
  },
}));

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "lark-history-command-"));
  sdk.clients.length = 0;
  sdk.userInfo.mockReset().mockResolvedValue({ code: 0, data: { open_id: "ou_authorized" } });
  sdk.refresh.mockReset().mockResolvedValue({ accessToken: "ROTATED_TOKEN", expiresIn: 7200 });
  sdk.request.mockReset().mockResolvedValue({
    code: 0,
    data: {
      items: [
        {
          message_id: "om_quote",
          chat_id: "oc_chat",
          thread_id: "omt_thread",
          create_time: "1000",
          msg_type: "image",
          body: { content: '{"image_key":"img-private"}' },
        },
      ],
    },
  });
  sdk.resource.mockReset().mockImplementation(async () => ({
    getReadableStream: () => Readable.from([Buffer.from("private-image-bytes")]),
  }));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(home, { recursive: true, force: true });
});

async function harness(historyUserOpenId?: string) {
  const store = await LarkChannelStore.open({ paseoHome: home, logger: pino({ level: "silent" }) });
  const original = await store.configure({
    createNew: true,
    appId: "cli_original",
    appSecret: "original-secret",
  });
  const receiving = await store.configure({
    createNew: true,
    appId: "cli_receiving",
    appSecret: "receiving-secret",
  });
  const unrelated = await store.configure({
    createNew: true,
    appId: "cli_default",
    appSecret: "default-secret",
  });
  for (const bot of [original, receiving, unrelated]) await store.setEnabled(bot.id, true);
  const invocations = await LarkInvocationContextStore.open(home);
  const context = await invocations.bind(
    await invocations.create({
      receivingBotId: receiving.id,
      receivingAppId: "cli_receiving",
      historyBotId: original.id,
      historyAppId: "cli_original",
      userId: "ou_user",
      ...(historyUserOpenId !== undefined ? { historyUserOpenId } : {}),
      chatId: "oc_chat",
      threadId: "omt_thread",
      rootMessageId: "om_root",
      messageId: "om_current",
      quotedMessageId: "om_quote",
      beforeTime: 2000,
    }),
    "agent-one",
    home,
  );
  const api: LarkHistoryTransport = {
    list: async () => ({ items: [], nextToken: null }),
    get: async (id) => ({
      message_id: id,
      chat_id: "oc_chat",
      thread_id: "omt_thread",
      create_time: "1000",
      body: { content: JSON.stringify({ file_key: "file_1", file_name: "report.pdf" }) },
    }),
    resource: async () => Readable.from([Buffer.from("pdf-bytes")]),
  };
  const factory = vi.fn(() => api);
  const agentIdentityCredential = await issueAgentLocalIdentityCredential(home, "agent-one");
  return { store, original, receiving, unrelated, context, factory, api, agentIdentityCredential };
}

test("local CLI service reads only original bot for a relay, never active/default bot, with no credentials in output", async () => {
  const { context, factory, agentIdentityCredential } = await harness();
  const result = await runLocalLarkHistory(
    {
      paseoHome: home,
      invocationId: context.invocationId,
      agentId: "agent-one",
      agentIdentityCredential,
      operation: "index",
    },
    factory,
  );
  expect(factory).toHaveBeenCalledWith(expect.objectContaining({ appId: "cli_original" }));
  expect(JSON.stringify(result)).not.toContain("secret");
  expect(JSON.stringify(result)).not.toContain(agentIdentityCredential);
  expect(result.context.receivingAppId).toBe("cli_receiving");
  expect(result.context.historyAppId).toBe("cli_original");
});

test("deleted or reconfigured invocation bot fails closed before a network read", async () => {
  const { store, original, context, factory, agentIdentityCredential } = await harness();
  await store.configure({ botId: original.id, appId: "cli_replacement" });
  await expect(
    runLocalLarkHistory(
      {
        paseoHome: home,
        invocationId: context.invocationId,
        agentId: "agent-one",
        agentIdentityCredential,
        operation: "index",
      },
      factory,
    ),
  ).rejects.toThrow("refusing unrelated bot fallback");
  expect(factory).not.toHaveBeenCalled();
});

test("scoped attachment is materialized as a local private file, not sent to Lark", async () => {
  const { context, factory, agentIdentityCredential } = await harness();
  const result = await runLocalLarkHistory(
    {
      paseoHome: home,
      invocationId: context.invocationId,
      agentId: "agent-one",
      agentIdentityCredential,
      operation: "attachment",
      messageId: "om_quote",
      key: "file_1",
    },
    factory,
  );
  expect(result.attachment?.path).toMatch(/\.pdf$/u);
  expect(await readFile(result.attachment!.path, "utf8")).toBe("pdf-bytes");
  expect(result.attachment?.sizeBytes).toBe(9);
  expect((await stat(result.attachment!.path)).mode & 0o777).toBe(0o600);
  expect((await stat(path.dirname(result.attachment!.path))).mode & 0o777).toBe(0o700);
});

test("generated Skill is discoverable by all supported providers and has no credentials", async () => {
  const { agentIdentityCredential } = await harness();
  for (const root of [".agents", ".claude", ".codex", ".trae"]) {
    const skill = await readFile(
      path.join(home, root, "skills", "lark-conversation-history", "SKILL.md"),
      "utf8",
    );
    expect(skill).toContain("paseo lark history index");
    expect(skill).toContain("PASEO_AGENT_ID");
    expect(skill).toContain("trusted-local-process");
    expect(skill).toContain("not authentication");
    expect(skill).not.toContain("original-secret");
    expect(skill).not.toContain(agentIdentityCredential);
  }
});

test("changing the routing ID to a different context's owner cannot reuse another agent's credential", async () => {
  const { context, factory, agentIdentityCredential } = await harness();
  const invocations = await LarkInvocationContextStore.open(home);
  const other = await invocations.bind(
    await invocations.create({ ...context, messageId: "om_other" }),
    "agent-two",
    home,
  );
  await expect(
    runLocalLarkHistory(
      {
        paseoHome: home,
        invocationId: other.invocationId,
        agentId: "agent-two",
        agentIdentityCredential,
        operation: "index",
      },
      factory,
    ),
  ).rejects.toThrow("identity credential");
  expect(factory).not.toHaveBeenCalled();
  const result = await runLocalLarkHistory(
    {
      paseoHome: home,
      invocationId: other.invocationId,
      agentId: "agent-two",
      agentIdentityCredential: await issueAgentLocalIdentityCredential(home, "agent-two"),
      operation: "index",
    },
    factory,
  );
  expect(result.context.agentId).toBe("agent-two");
});

test("environment ID alone cannot authorize the local history service", async () => {
  const { context, factory } = await harness();
  await expect(
    runLocalLarkHistory(
      {
        paseoHome: home,
        invocationId: context.invocationId,
        agentId: "agent-one",
        operation: "index",
      },
      factory,
    ),
  ).rejects.toThrow("identity credential");
  expect(factory).not.toHaveBeenCalled();
});

async function authorize(
  openId = "ou_authorized",
  expired = false,
  overrides: Partial<StoredLarkUserOAuthCredential> = {},
) {
  const oauth = await LarkUserOAuthStore.open({ paseoHome: home });
  const now = new Date().toISOString();
  await oauth.set({
    appId: "cli_original",
    openId,
    userAccessToken: "SOURCE_USER_TOKEN",
    refreshToken: "SOURCE_REFRESH_TOKEN",
    expiresAt: new Date(Date.now() + (expired ? -1000 : 3_600_000)).toISOString(),
    refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    scope: "im:message:readonly",
    email: null,
    displayName: null,
    authorizedAt: now,
    updatedAt: now,
    ...overrides,
  });
  return oauth;
}

async function seedUnrelatedAuthorizationState(oauth: LarkUserOAuthStore) {
  await oauth.set({
    ...oauth.get("cli_original")!,
    appId: "cli_unrelated",
    openId: "ou_unrelated",
    userAccessToken: "UNRELATED_USER_TOKEN",
    refreshToken: "UNRELATED_REFRESH_TOKEN",
  });
  await oauth.setPendingAuthorization({
    state: "pending-unrelated",
    appId: "cli_unrelated",
    redirectUri: "http://localhost/callback",
    expiresAt: Date.now() + 60_000,
  });
  await oauth.setAuthorizationCallback({
    state: "callback-unrelated",
    code: "PRIVATE_CALLBACK_CODE",
    error: null,
    expiresAt: Date.now() + 60_000,
  });
}

function readOAuthDisk() {
  return readFile(path.join(home, "channels", "lark-user-oauth.json"), "utf8");
}

test.each(["index", "message", "quote", "attachment"] as const)(
  "user-bound %s resolves source app authorization before reads and never exposes its token",
  async (operation) => {
    const { context, factory, agentIdentityCredential } = await harness("ou_authorized");
    await authorize();
    const result = await runLocalLarkHistory(
      {
        paseoHome: home,
        invocationId: context.invocationId,
        agentId: "agent-one",
        agentIdentityCredential,
        operation,
        messageId: "om_quote",
        key: "file_1",
      },
      factory,
    );
    expect(factory).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ appId: "cli_original", appSecret: "original-secret" }),
      "SOURCE_USER_TOKEN",
    );
    expect(sdk.userInfo).toHaveBeenCalledExactlyOnceWith(
      {},
      { userAccessToken: "SOURCE_USER_TOKEN" },
    );
    expect(sdk.clients.every((options) => options.appId === "cli_original")).toBe(true);
    expect(sdk.clients.every((options) => options.logger !== undefined)).toBe(true);
    expect(sdk.refresh).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toMatch(/TOKEN|secret/);
    expect(result.context.historyUserOpenId).toBe("ou_authorized");
  },
);

test.each([
  ["expired", -1000],
  ["within refresh window", 299_999],
  ["at refresh boundary", 300_000],
] as const)(
  "%s user token fails read-only without SDK refresh or disk changes",
  async (_label, ttl) => {
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    const { context, factory, agentIdentityCredential } = await harness("ou_authorized");
    const oauth = await authorize("ou_authorized", false, {
      expiresAt: new Date(now + ttl).toISOString(),
    });
    await seedUnrelatedAuthorizationState(oauth);
    const before = await readOAuthDisk();
    const error = await runLocalLarkHistory(
      {
        paseoHome: home,
        invocationId: context.invocationId,
        agentId: "agent-one",
        agentIdentityCredential,
        operation: "attachment",
        messageId: "om_quote",
        key: "file_1",
      },
      factory,
    ).catch((failure: unknown) => failure);
    expect(String(error)).toContain("history_user_authorization_required");
    expect(`${String(error)} ${JSON.stringify(error)}`).not.toMatch(/PRIVATE|TOKEN|secret/);
    expect(sdk.refresh).not.toHaveBeenCalled();
    expect(sdk.userInfo).not.toHaveBeenCalled();
    expect(factory).not.toHaveBeenCalled();
    expect((await readOAuthDisk()) === before).toBe(true);
    expect(await readdir(path.join(home, "cache")).catch(() => [])).toEqual([]);
  },
);

test("a rejected refresh response is never requested and cannot delete disk credentials", async () => {
  const { context, factory, agentIdentityCredential } = await harness("ou_authorized");
  const oauth = await authorize("ou_authorized", true);
  await seedUnrelatedAuthorizationState(oauth);
  const before = await readOAuthDisk();
  sdk.refresh.mockRejectedValue(new Error("invalid_grant PRIVATE SOURCE_REFRESH_TOKEN"));
  const error = await runLocalLarkHistory(
    {
      paseoHome: home,
      invocationId: context.invocationId,
      agentId: "agent-one",
      agentIdentityCredential,
      operation: "index",
    },
    factory,
  ).catch((failure: unknown) => failure);
  expect(String(error)).toContain("history_user_authorization_required");
  expect(`${String(error)} ${JSON.stringify(error)}`).not.toMatch(/PRIVATE|TOKEN/);
  expect(sdk.refresh).not.toHaveBeenCalled();
  expect(factory).not.toHaveBeenCalled();
  expect(sdk.userInfo).not.toHaveBeenCalled();
  expect((await readOAuthDisk()) === before).toBe(true);
});

test.each(["disconnect", "replacement", "unrelated"] as const)(
  "expired history cannot overwrite a daemon %s while an attempted refresh is awaited",
  async (change) => {
    const { context, factory, agentIdentityCredential } = await harness("ou_authorized");
    const oauth = await authorize("ou_authorized", true);
    await seedUnrelatedAuthorizationState(oauth);
    let expectedDisk = await readOAuthDisk();
    sdk.refresh.mockImplementation(async () => {
      const daemonStore = await LarkUserOAuthStore.open({ paseoHome: home });
      if (change === "disconnect") await daemonStore.delete("cli_original");
      if (change === "replacement")
        await daemonStore.set({ ...daemonStore.get("cli_original")!, openId: "ou_other" });
      await daemonStore.set({
        ...daemonStore.get("cli_unrelated")!,
        userAccessToken: "NEW_UNRELATED_USER_TOKEN",
      });
      await daemonStore.deletePendingAuthorization("pending-unrelated");
      await daemonStore.setPendingAuthorization({
        state: "new-pending",
        appId: "cli_unrelated",
        redirectUri: "http://localhost/callback",
        expiresAt: Date.now() + 60_000,
      });
      await daemonStore.setAuthorizationCallback({
        state: "new-callback",
        code: "NEW_PRIVATE_CALLBACK_CODE",
        error: null,
        expiresAt: Date.now() + 60_000,
      });
      expectedDisk = await readOAuthDisk();
      return { accessToken: "ROTATED_TOKEN", expiresIn: 7200 };
    });
    const error = await runLocalLarkHistory(
      {
        paseoHome: home,
        invocationId: context.invocationId,
        agentId: "agent-one",
        agentIdentityCredential,
        operation: "index",
      },
      factory,
    ).catch((failure: unknown) => failure);
    expect((await readOAuthDisk()) === expectedDisk).toBe(true);
    expect(String(error)).toContain("history_user_authorization_required");
    expect(`${String(error)} ${JSON.stringify(error)}`).not.toMatch(/PRIVATE|TOKEN|secret/);
    expect(sdk.refresh).not.toHaveBeenCalled();
    expect(sdk.userInfo).not.toHaveBeenCalled();
    expect(factory).not.toHaveBeenCalled();
  },
);

test.each([
  "openId",
  "authorizedAt",
  "updatedAt",
  "userAccessToken",
  "refreshToken",
  "disconnected",
] as const)(
  "source %s change during live validation rejects stale auth and preserves concurrent disk state",
  async (change) => {
    const { context, factory, agentIdentityCredential } = await harness("ou_authorized");
    const oauth = await authorize();
    await seedUnrelatedAuthorizationState(oauth);
    let expectedDisk = "";
    sdk.userInfo.mockImplementation(async () => {
      const daemonStore = await LarkUserOAuthStore.open({ paseoHome: home });
      if (change === "disconnected") await daemonStore.delete("cli_original");
      else {
        await daemonStore.set({
          ...daemonStore.get("cli_original")!,
          [change]: {
            openId: "ou_other",
            authorizedAt: "2026-12-09T00:00:00.000Z",
            updatedAt: "2026-12-09T00:00:00.001Z",
            userAccessToken: "REPLACEMENT_USER_TOKEN",
            refreshToken: "REPLACEMENT_REFRESH_TOKEN",
          }[change],
        });
      }
      await daemonStore.set({
        ...daemonStore.get("cli_unrelated")!,
        userAccessToken: "NEW_UNRELATED_USER_TOKEN",
      });
      await daemonStore.setPendingAuthorization({
        state: "new-pending",
        appId: "cli_unrelated",
        redirectUri: "http://localhost/callback",
        expiresAt: Date.now() + 60_000,
      });
      await daemonStore.setAuthorizationCallback({
        state: "new-callback",
        code: "NEW_PRIVATE_CALLBACK_CODE",
        error: null,
        expiresAt: Date.now() + 60_000,
      });
      expectedDisk = await readOAuthDisk();
      return { code: 0, data: { open_id: "ou_authorized" } };
    });
    const error = await runLocalLarkHistory(
      {
        paseoHome: home,
        invocationId: context.invocationId,
        agentId: "agent-one",
        agentIdentityCredential,
        operation: "index",
      },
      factory,
    ).catch((failure: unknown) => failure);
    expect(String(error)).toContain(
      change === "disconnected"
        ? "history_user_authorization_required"
        : "history_user_identity_changed",
    );
    expect(`${String(error)} ${JSON.stringify(error)}`).not.toMatch(/PRIVATE|TOKEN|secret/);
    expect(factory).not.toHaveBeenCalled();
    expect(sdk.refresh).not.toHaveBeenCalled();
    expect(sdk.userInfo).toHaveBeenCalledExactlyOnceWith(
      {},
      { userAccessToken: "SOURCE_USER_TOKEN" },
    );
    expect(expectedDisk).not.toBe("");
    expect((await readOAuthDisk()) === expectedDisk).toBe(true);
  },
);

test("unrelated credential and pending authorization changes during validation are preserved without blocking source history", async () => {
  const { context, factory, agentIdentityCredential } = await harness("ou_authorized");
  const oauth = await authorize("ou_authorized", false, { refreshTokenExpiresAt: null });
  await seedUnrelatedAuthorizationState(oauth);
  let expectedDisk = "";
  sdk.userInfo.mockImplementation(async () => {
    const daemonStore = await LarkUserOAuthStore.open({ paseoHome: home });
    await daemonStore.set({
      ...daemonStore.get("cli_unrelated")!,
      userAccessToken: "NEW_UNRELATED_USER_TOKEN",
    });
    await daemonStore.deletePendingAuthorization("pending-unrelated");
    await daemonStore.setPendingAuthorization({
      state: "replacement-pending",
      appId: "cli_unrelated",
      redirectUri: "http://localhost/callback",
      expiresAt: Date.now() + 60_000,
    });
    expectedDisk = await readOAuthDisk();
    return { code: 0, data: { open_id: "ou_authorized" } };
  });
  await runLocalLarkHistory(
    {
      paseoHome: home,
      invocationId: context.invocationId,
      agentId: "agent-one",
      agentIdentityCredential,
      operation: "index",
    },
    factory,
  );
  expect(factory).toHaveBeenCalledWith(expect.anything(), "SOURCE_USER_TOKEN");
  expect(sdk.refresh).not.toHaveBeenCalled();
  expect(expectedDisk).not.toBe("");
  expect((await readOAuthDisk()) === expectedDisk).toBe(true);
});

test("valid user history leaves expired pending authorizations and callbacks untouched on disk", async () => {
  const { context, factory, agentIdentityCredential } = await harness("ou_authorized");
  const oauth = await authorize();
  await seedUnrelatedAuthorizationState(oauth);
  await oauth.setPendingAuthorization({
    state: "expired-pending",
    appId: "cli_unrelated",
    redirectUri: "http://localhost/callback",
    expiresAt: Date.now() - 1000,
  });
  const before = await readOAuthDisk();
  const deletions: Promise<void>[] = [];
  const originalDelete = LarkUserOAuthStore.prototype.deletePendingAuthorization;
  vi.spyOn(LarkUserOAuthStore.prototype, "deletePendingAuthorization").mockImplementation(
    function (this: LarkUserOAuthStore, state) {
      const deletion = originalDelete.call(this, state);
      deletions.push(deletion);
      return deletion;
    },
  );
  await runLocalLarkHistory(
    {
      paseoHome: home,
      invocationId: context.invocationId,
      agentId: "agent-one",
      agentIdentityCredential,
      operation: "index",
    },
    factory,
  );
  await Promise.all(deletions);
  expect((await readOAuthDisk()) === before).toBe(true);
  expect(deletions).toHaveLength(0);
  expect(sdk.refresh).not.toHaveBeenCalled();
});

test.each([
  { label: "missing scope", scope: null },
  { label: "wrong scope", scope: "im:message.group_msg" },
  { label: "scope substring", scope: "im:message:readonly_extra" },
  { label: "malformed token expiry", expiresAt: "invalid" },
  {
    label: "expired refresh grant",
    refreshTokenExpiresAt: "2000-01-01T00:00:00.000Z",
  },
  { label: "malformed refresh expiry", refreshTokenExpiresAt: "invalid" },
])(
  "$label fails preflight without refresh, live validation, private reads or disk changes",
  async ({ label: _label, ...overrides }) => {
    const { context, factory, agentIdentityCredential } = await harness("ou_authorized");
    const oauth = await authorize("ou_authorized", false, overrides);
    await seedUnrelatedAuthorizationState(oauth);
    const before = await readOAuthDisk();
    const error = await runLocalLarkHistory(
      {
        paseoHome: home,
        invocationId: context.invocationId,
        agentId: "agent-one",
        agentIdentityCredential,
        operation: "index",
      },
      factory,
    ).catch((failure: unknown) => failure);
    expect(String(error)).toContain("history_user_authorization_required");
    expect(`${String(error)} ${JSON.stringify(error)}`).not.toMatch(/PRIVATE|TOKEN|secret/);
    expect(sdk.refresh).not.toHaveBeenCalled();
    expect(sdk.userInfo).not.toHaveBeenCalled();
    expect(factory).not.toHaveBeenCalled();
    expect((await readOAuthDisk()) === before).toBe(true);
  },
);

test.each([
  "missing",
  "stored-changed",
  "live-changed",
  "live-missing",
  "revoked",
  "denied",
  "temporary",
] as const)(
  "%s authorization fails explicitly before any private attachment read or cache",
  async (failure) => {
    const { context, factory, agentIdentityCredential } = await harness("ou_authorized");
    if (failure !== "missing")
      await authorize(failure === "stored-changed" ? "ou_other" : "ou_authorized");
    if (failure === "live-changed")
      sdk.userInfo.mockResolvedValue({ code: 0, data: { open_id: "ou_other" } });
    if (failure === "live-missing") sdk.userInfo.mockResolvedValue({ code: 0, data: {} });
    if (failure === "revoked")
      sdk.userInfo.mockRejectedValue({
        response: { status: 401, data: { code: 99991672, msg: "PRIVATE SOURCE_USER_TOKEN" } },
      });
    if (failure === "temporary")
      sdk.userInfo.mockRejectedValue({
        response: { status: 503, data: { msg: "PRIVATE SOURCE_USER_TOKEN" } },
      });
    if (failure === "denied")
      sdk.userInfo.mockRejectedValue({
        response: { status: 403, data: { code: 99991679, msg: "PRIVATE SOURCE_USER_TOKEN" } },
      });
    const expected = {
      missing: "history_user_authorization_required",
      "stored-changed": "history_user_identity_changed",
      "live-changed": "history_user_identity_changed",
      "live-missing": "history_user_identity_changed",
      revoked: "history_user_authorization_required",
      denied: "history_user_access_denied",
      temporary: "history_user_authorization_unavailable",
    }[failure];
    const error = await runLocalLarkHistory(
      {
        paseoHome: home,
        invocationId: context.invocationId,
        agentId: "agent-one",
        agentIdentityCredential,
        operation: "attachment",
        messageId: "om_quote",
        key: "file_1",
      },
      factory,
    ).catch((caught: unknown) => caught);
    expect(String(error)).toContain(expected);
    expect(`${String(error)} ${JSON.stringify(error)}`).not.toMatch(/PRIVATE|TOKEN|secret/);
    expect(factory).not.toHaveBeenCalled();
    if (failure === "stored-changed") expect(sdk.userInfo).not.toHaveBeenCalled();
    expect(await readdir(path.join(home, "cache")).catch(() => [])).toEqual([]);
  },
);

test("sender identity alone keeps legacy history on bot auth without probing OAuth", async () => {
  const { context, factory, agentIdentityCredential } = await harness();
  await authorize("ou_other");
  await runLocalLarkHistory(
    {
      paseoHome: home,
      invocationId: context.invocationId,
      agentId: "agent-one",
      agentIdentityCredential,
      operation: "index",
    },
    factory,
  );
  expect(factory).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ appId: "cli_original" }),
  );
  expect(sdk.userInfo).not.toHaveBeenCalled();
});

test("the real CLI history transport downloads a user-owned image into a private physical cache", async () => {
  const { context, agentIdentityCredential } = await harness("ou_authorized");
  await authorize();
  const result = await runLocalLarkHistory({
    paseoHome: home,
    invocationId: context.invocationId,
    agentId: "agent-one",
    agentIdentityCredential,
    operation: "attachment",
    messageId: "om_quote",
    key: "img-private",
  });
  expect(await readFile(result.attachment!.path, "utf8")).toBe("private-image-bytes");
  expect(result.attachment).toMatchObject({ type: "image", key: "img-private", sizeBytes: 19 });
  expect((await stat(result.attachment!.path)).mode & 0o777).toBe(0o600);
  expect((await stat(path.dirname(result.attachment!.path))).mode & 0o777).toBe(0o700);
  expect(sdk.request).toHaveBeenCalledTimes(2);
  expect(sdk.resource).toHaveBeenCalledExactlyOnceWith(
    {
      path: { message_id: "om_quote", file_key: "img-private" },
      params: { type: "image" },
    },
    { userAccessToken: "SOURCE_USER_TOKEN" },
  );
  expect(
    [...sdk.request.mock.calls, ...sdk.resource.mock.calls, ...sdk.userInfo.mock.calls].every(
      (call) => call[1]?.userAccessToken === "SOURCE_USER_TOKEN",
    ),
  ).toBe(true);
  expect(JSON.stringify(result)).not.toMatch(/TOKEN|secret/);
});

test.each(["forged-key", "oversized", "denied-representation", "revoked-resource"] as const)(
  "%s user image cannot be cached or served by falling back to bot auth",
  async (failure) => {
    const { context, agentIdentityCredential } = await harness("ou_authorized");
    await authorize();
    if (failure === "oversized")
      sdk.resource.mockResolvedValue({
        getReadableStream: () => Readable.from([Buffer.alloc(20 * 1024 * 1024 + 1)]),
      });
    if (failure === "denied-representation")
      sdk.request.mockResolvedValueOnce({
        code: 99991679,
        msg: "PRIVATE SOURCE_USER_TOKEN",
      });
    if (failure === "revoked-resource")
      sdk.resource.mockRejectedValue({
        response: { status: 401, data: { code: 99991672, msg: "PRIVATE SOURCE_USER_TOKEN" } },
      });
    const error = await runLocalLarkHistory({
      paseoHome: home,
      invocationId: context.invocationId,
      agentId: "agent-one",
      agentIdentityCredential,
      operation: "attachment",
      messageId: "om_quote",
      key: failure === "forged-key" ? "img-forged" : "img-private",
    }).catch((caught: unknown) => caught);
    expect(String(error)).toContain(
      {
        "forged-key": "not in the scoped",
        oversized: "20 MiB size limit",
        "denied-representation": "history_user_access_denied",
        "revoked-resource": "history_user_authorization_required",
      }[failure],
    );
    expect(`${String(error)} ${JSON.stringify(error)}`).not.toMatch(/PRIVATE|TOKEN|secret/);
    expect(await readdir(path.join(home, "cache")).catch(() => [])).toEqual([]);
    if (failure === "forged-key" || failure === "denied-representation") {
      expect(sdk.resource).not.toHaveBeenCalled();
    }
    expect(
      [...sdk.request.mock.calls, ...sdk.resource.mock.calls].every(
        (call) => call[1]?.userAccessToken === "SOURCE_USER_TOKEN",
      ),
    ).toBe(true);
  },
);
