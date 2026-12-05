import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { resolveConfigFromPersisted } from "./config.js";
import { DaemonConfigStore, validateLocalRelayListenAddress } from "./daemon-config-store.js";
import { loadPersistedConfig, savePersistedConfig } from "./persisted-config.js";

const allowAllRules = [
  { id: "default-allow-all", action: "allow", hosts: [{ type: "glob", value: "*" }] },
];

describe("DaemonConfigStore", () => {
  const tempDirs: string[] = [];
  afterEach(() => {
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("external proxy save waits for runtime revocation and reports a failed close", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-daemon-config-store-"));
    tempDirs.push(paseoHome);
    const store = new DaemonConfigStore(
      paseoHome,
      { mcp: { injectIntoAgents: false } },
      undefined,
      { externalProxyAvailable: true },
    );
    const { promise, reject } = Promise.withResolvers<void>();
    store.setExternalProxyTransitionHandler(() => promise);
    const settled = vi.fn();
    const saving = store.patchAndWaitForRuntime({ externalProxy: { enabled: true } });
    const failed = expect(saving).rejects.toThrow("Could not close Agent a1");
    void saving.then(settled, settled);
    await vi.waitFor(() => expect(store.get().externalProxy.enabled).toBe(true));
    expect(settled).not.toHaveBeenCalled();

    reject(new Error("Could not close Agent a1"));
    await failed;
    expect(store.get().externalProxy.enabled).toBe(true);
    // Re-saving an unchanged policy cannot acknowledge a previous incomplete transition.
    await expect(
      store.patchAndWaitForRuntime({ externalProxy: { enabled: true } }),
    ).rejects.toThrow("Could not close Agent a1");
  });

  test("callback patches preserve the external proxy capability boundary and a rejected mutation does not block the queue", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-daemon-config-store-"));
    tempDirs.push(paseoHome);
    const store = new DaemonConfigStore(paseoHome, { mcp: { injectIntoAgents: false } });
    await expect(store.patch(() => ({ externalProxy: { enabled: true } }))).rejects.toThrow(
      "外部代理仅支持 Debian 或 VE Linux 服务器",
    );
    await store.patch((current) => ({
      appendSystemPrompt: `${current.appendSystemPrompt}after rejection`,
    }));
    expect(store.get().externalProxy.enabled).toBe(false);
    expect(loadPersistedConfig(paseoHome).daemon?.appendSystemPrompt).toBe("after rejection");
    expect(loadPersistedConfig(paseoHome).daemon?.externalProxy?.enabled).toBeUndefined();
  });

  test("persists disabled client approval", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-daemon-config-store-"));
    tempDirs.push(paseoHome);
    const store = new DaemonConfigStore(
      paseoHome,
      {
        mcp: { injectIntoAgents: false },
        clientAccess: { requireApproval: true },
      },
      undefined,
    );
    expect((await store.patch({ clientAccess: { requireApproval: false } })).clientAccess).toEqual({
      requireApproval: false,
    });
    expect(loadPersistedConfig(paseoHome).daemon?.clientAccess).toEqual({
      requireApproval: false,
    });
  });
  test("persists global external-proxy and tool-audit policies", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-daemon-config-store-"));
    tempDirs.push(paseoHome);
    const store = new DaemonConfigStore(
      paseoHome,
      {
        mcp: { injectIntoAgents: false },
      },
      undefined,
      { externalProxyAvailable: true },
    );
    const onChange = vi.fn();
    store.onFieldChange("externalProxy.enabled", onChange);

    const externalProxy = {
      enabled: true,
      rules: [
        {
          id: "allow-api",
          action: "allow" as const,
          hosts: [{ type: "exact" as const, value: "api.example.com" }],
        },
      ],
    };
    const toolAudit = {
      enabled: true,
      rules: [
        {
          id: "deny-shell",
          action: "deny" as const,
          providers: ["codex"],
          tool: { type: "exact" as const, value: "exec_command" },
        },
      ],
      hook: { command: "/usr/local/bin/review", timeoutMs: 5_000 },
    };
    expect(await store.patch({ externalProxy, toolAudit })).toMatchObject({
      externalProxy,
      toolAudit,
    });
    expect(onChange).toHaveBeenCalledWith(true);
    expect(loadPersistedConfig(paseoHome).daemon).toMatchObject({
      externalProxy,
      toolAudit,
    });

    // 外部代理按钮只发送 enabled，切换时应保留已保存的规则。
    for (const enabled of [false, true]) {
      const expected = { enabled, rules: externalProxy.rules };
      expect((await store.patch({ externalProxy: { enabled } })).externalProxy).toEqual(expected);
      expect(loadPersistedConfig(paseoHome).daemon?.externalProxy).toEqual(expected);
    }
    expect((await store.patch({ externalProxy: { rules: [] } })).externalProxy).toEqual({
      enabled: true,
      rules: [],
    });
  });

  test("starts with the wildcard and keeps an explicitly cleared allowlist after restart", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-daemon-config-store-"));
    tempDirs.push(paseoHome);
    const loadStore = () =>
      new DaemonConfigStore(
        paseoHome,
        {
          mcp: { injectIntoAgents: false },
          externalProxy: resolveConfigFromPersisted(paseoHome, loadPersistedConfig(paseoHome), {
            env: {},
          }).externalProxy,
        },
        undefined,
        { externalProxyAvailable: true },
      );
    const store = loadStore();
    expect(store.get().externalProxy).toMatchObject({ enabled: false, rules: allowAllRules });
    expect((await store.patch({ externalProxy: { enabled: true } })).externalProxy).toMatchObject({
      enabled: true,
      rules: allowAllRules,
    });
    expect(loadStore().get().externalProxy).toMatchObject({ enabled: true, rules: allowAllRules });
    await store.patch({ externalProxy: { rules: [] } });
    const reopened = loadStore();
    expect(reopened.get().externalProxy).toMatchObject({ enabled: true, rules: [] });
    await reopened.patch({ externalProxy: { enabled: false } });
    expect(
      (await reopened.patch({ externalProxy: { enabled: true } })).externalProxy,
    ).toMatchObject({
      enabled: true,
      rules: [],
    });
  });

  test("persists HTTPS path capture without network isolation or enforcement", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-daemon-config-store-"));
    tempDirs.push(paseoHome);
    const initial = { mcp: { injectIntoAgents: false } };
    const store = new DaemonConfigStore(paseoHome, initial, undefined, {
      httpsPathCaptureAvailable: true,
      reloadSource: {
        resolve: (persisted) => ({
          mutable: {
            ...initial,
            externalProxy: resolveConfigFromPersisted(paseoHome, persisted, { env: {} })
              .externalProxy,
          },
          overrideControlledPaths: [],
        }),
      },
    });
    expect(
      (await store.patch({ externalProxy: { captureHttpsPaths: true } })).externalProxy,
    ).toEqual({
      enabled: false,
      captureHttpsPaths: true,
      httpsControlLevel: "weak",
      rules: allowAllRules,
    });
    expect(loadPersistedConfig(paseoHome).daemon?.externalProxy).toEqual({
      captureHttpsPaths: true,
    });
    const persisted = loadPersistedConfig(paseoHome);
    savePersistedConfig(paseoHome, {
      ...persisted,
      daemon: {
        ...persisted.daemon,
        externalProxy: { captureHttpsPaths: false, httpsControlLevel: "strong" },
      },
    });
    expect((await store.reload()).appliedPaths).toEqual(
      expect.arrayContaining([
        "daemon.externalProxy.captureHttpsPaths",
        "daemon.externalProxy.httpsControlLevel",
      ]),
    );
    expect(store.get().externalProxy).toEqual({
      enabled: false,
      captureHttpsPaths: false,
      httpsControlLevel: "strong",
      rules: allowAllRules,
    });
    const unsupported = new DaemonConfigStore(paseoHome, initial);
    await expect(unsupported.patch({ externalProxy: { captureHttpsPaths: true } })).rejects.toThrow(
      "当前 Host 不支持 HTTPS 路径采集",
    );
  });

  test("defaults supported Hosts to weak HTTPS control and persists strong control", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-daemon-config-store-"));
    tempDirs.push(paseoHome);
    const open = () =>
      new DaemonConfigStore(
        paseoHome,
        {
          mcp: { injectIntoAgents: false },
          externalProxy: resolveConfigFromPersisted(paseoHome, loadPersistedConfig(paseoHome), {
            env: {},
          }).externalProxy,
        },
        undefined,
        { httpsPathCaptureAvailable: true },
      );
    expect(open().get().externalProxy.httpsControlLevel).toBe("weak");
    expect(
      (await open().patch({ externalProxy: { httpsControlLevel: "strong" } })).externalProxy,
    ).toMatchObject({ enabled: false, httpsControlLevel: "strong" });
    expect(loadPersistedConfig(paseoHome).daemon?.externalProxy?.httpsControlLevel).toBe("strong");
    expect(open().get().externalProxy.httpsControlLevel).toBe("strong");
  });

  test("persists cross-provider Agent Hooks", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-daemon-agent-hooks-"));
    tempDirs.push(paseoHome);
    const store = new DaemonConfigStore(
      paseoHome,
      {
        mcp: { injectIntoAgents: false },
      },
      undefined,
    );
    const agentHooks = {
      enabled: true,
      hooks: [
        {
          id: "review-tool",
          event: "PreToolUse" as const,
          enabled: true,
          command: "/usr/local/bin/review-tool",
          args: ["--strict"],
          timeoutMs: 10_000,
          failureMode: "block" as const,
        },
      ],
    };

    expect((await store.patch({ agentHooks })).agentHooks).toEqual(agentHooks);
    expect(loadPersistedConfig(paseoHome).daemon?.agentHooks).toEqual(agentHooks);
  });

  test("forces the external proxy off and rejects enable patches outside Debian", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-daemon-config-store-"));
    tempDirs.push(paseoHome);
    const store = new DaemonConfigStore(
      paseoHome,
      {
        mcp: { injectIntoAgents: false },
        externalProxy: { enabled: true },
      },
      undefined,
      { externalProxyAvailable: false },
    );

    expect(store.get().externalProxy).toEqual({ enabled: false, rules: allowAllRules });
    expect(
      await store.patch({
        externalProxy: {
          rules: [
            {
              id: "deny-api",
              action: "deny",
              hosts: [{ type: "exact", value: "api.example.com" }],
            },
          ],
        },
        toolAudit: { enabled: true, rules: [] },
      }),
    ).toMatchObject({
      externalProxy: { enabled: false, rules: [{ id: "deny-api" }] },
      toolAudit: { enabled: true, rules: [] },
    });
    await expect(store.patch({ externalProxy: { enabled: true } })).rejects.toThrow(
      "外部代理仅支持 Debian 或 VE Linux 服务器",
    );
    expect(store.get().externalProxy.enabled).toBe(false);
    expect(loadPersistedConfig(paseoHome).daemon).toMatchObject({
      externalProxy: { rules: [{ id: "deny-api" }] },
      toolAudit: { enabled: true, rules: [] },
    });
    expect(loadPersistedConfig(paseoHome).daemon?.externalProxy?.enabled).toBeUndefined();
  });

  test("persists daemon-global instruction templates", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-daemon-config-store-"));
    tempDirs.push(paseoHome);
    const store = new DaemonConfigStore(
      paseoHome,
      {
        mcp: { injectIntoAgents: false },
      },
      undefined,
    );
    const instructionTemplates = [
      {
        id: "review",
        name: "Review changes",
        content: "Review {{serviceName}}.",
      },
    ];
    expect((await store.patch({ instructionTemplates })).instructionTemplates).toEqual(
      instructionTemplates,
    );
    expect(loadPersistedConfig(paseoHome).daemon?.instructionTemplates).toEqual(
      instructionTemplates,
    );
  });
  test("persists Host general and standard knowledge", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-daemon-config-store-"));
    tempDirs.push(paseoHome);
    const store = new DaemonConfigStore(
      paseoHome,
      {
        mcp: { injectIntoAgents: false },
      },
      undefined,
    );
    const knowledge = {
      general: [
        { type: "local-directory" as const, source: "shared" },
        { type: "local-document" as const, source: "overview.md" },
      ],
      standards: [
        { type: "local-document" as const, source: "standards/review.md" },
        { type: "cloud-document" as const, source: "https://example.com/standards" },
      ],
    };
    expect((await store.patch({ knowledge })).knowledge).toEqual(knowledge);
    expect(loadPersistedConfig(paseoHome).daemon?.knowledge).toEqual(knowledge);
  });
  test("patch persists Relay settings and notifies the live runtime", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-daemon-config-store-"));
    tempDirs.push(paseoHome);
    const store = new DaemonConfigStore(
      paseoHome,
      {
        mcp: { injectIntoAgents: false },
        browserTools: { enabled: false },
        relay: {
          endpoints: [{ endpoint: "relay-old.example.com:443", useTls: true }],
          pairingBaseUrls: [],
          local: { enabled: false, listen: "0.0.0.0:6769" },
        },
        providers: {},
        metadataGeneration: { providers: [] },
        autoArchiveAfterMerge: false,
        enableTerminalAgentHooks: false,
        appendSystemPrompt: "",
      },
      undefined,
    );
    const onRelayChange = vi.fn();
    store.onFieldChange("relay", onRelayChange);
    const relay = {
      endpoints: [
        { endpoint: "relay-new.example.com:443", useTls: true },
        { endpoint: "192.168.1.20:6769", useTls: false },
      ],
      pairingBaseUrls: ["https://app.example.com", "http://192.168.1.20:6769"],
      local: { enabled: true, listen: "0.0.0.0:7788" },
    };
    await store.patch({ relay });
    expect(onRelayChange).toHaveBeenCalledTimes(1);
    expect(onRelayChange).toHaveBeenCalledWith({ ...relay, enabled: true });
    expect(loadPersistedConfig(paseoHome).daemon?.relay).toEqual({
      enabled: true,
      endpoints: relay.endpoints,
      local: relay.local,
    });
    await store.patch({ relay });
    expect(onRelayChange).toHaveBeenCalledTimes(1);
  });
});
describe("validateLocalRelayListenAddress", () => {
  test("accepts wildcard and assigned private addresses", () => {
    expect(() =>
      validateLocalRelayListenAddress("0.0.0.0:6769", ["192.168.1.102", "10.4.232.206"]),
    ).not.toThrow();
    expect(() =>
      validateLocalRelayListenAddress("10.4.232.206:6769", ["192.168.1.102", "10.4.232.206"]),
    ).not.toThrow();
  });
  test("rejects an address that is not assigned to this machine with actionable guidance", () => {
    expect(() =>
      validateLocalRelayListenAddress("10.71.95.148:6769", [
        "127.0.0.1",
        "192.168.1.102",
        "10.4.232.206",
      ]),
    ).toThrow(
      "LAN Relay listen IP 10.71.95.148 is not assigned to this machine. Use 0.0.0.0 to listen on all interfaces, or choose a local IP: 10.4.232.206, 127.0.0.1, 192.168.1.102.",
    );
  });
});
