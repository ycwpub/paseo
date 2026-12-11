import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { WebSocket, WebSocketServer } from "ws";
import { expect, it, vi } from "vitest";
import { createTestPaseoDaemon } from "../../test-utils/paseo-daemon.js";
import { createTestAgentClients } from "../../test-utils/fake-agent-client.js";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
  FileBackedProjectRegistry,
} from "../../workspace-registry.js";
import { generateProjectId, generateWorkspaceId } from "../../workspace-registry-model.js";
import { ProviderSnapshotManager } from "../../agent/provider-snapshot-manager.js";
import { createAgentCommand } from "../../agent/create-agent/create.js";
import { ensureUnarchivedAgentLoaded } from "../../agent/agent-loading.js";
import { WecomChannelStore } from "./wecom-channel-store.js";
import { WecomChannelService } from "./wecom-channel-service.js";
import { createWecomPaseoExecution } from "./wecom-paseo-execution.js";
import { WecomChannelManagement } from "./wecom-management.js";

interface PermissionCard {
  task_id: string;
  button_list: Array<{ key: string }>;
}
interface TestFrame {
  headers?: { req_id?: string };
  body?: {
    stream?: { content?: string; finish?: boolean };
    template_card?: PermissionCard;
  };
}

it("isolated host serves real WeCom management RPCs and persists legacy credentials privately", async () => {
  const host = await createTestPaseoDaemon({ mcpEnabled: false, pluginsEnabled: false });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${host.port}/ws` });
  try {
    await client.connect();
    expect(client.getLastServerInfoMessage()?.features?.wecomBotApplication).toBe(true);
    expect(client.getLastServerInfoMessage()?.features?.wecomChannelManagement).toBe(true);
    expect((await client.manageWecomChannel({ action: "list" })).bots).toEqual([]);
    const added = await client.manageWecomChannel({
      action: "saveBot",
      config: { botId: "second-rpc-bot", secret: "second-rpc-secret", enabled: false },
    });
    expect(added.error).toBeNull();
    expect(added.bots).toHaveLength(1);
    const botKey = added.bots[0]!.botKey;
    const secondFile = path.join(
      host.paseoHome,
      "channels",
      "wecom",
      "bots",
      botKey,
      "channels",
      "wecom.json",
    );
    expect(JSON.stringify(added)).not.toContain("second-rpc-secret");
    expect((await stat(secondFile)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(secondFile, "utf8")).config.secret).toBe("second-rpc-secret");
    const taskSnapshot = await client.manageWecomChannel({
      action: "saveTask",
      task: {
        id: "rpc-task",
        botKey,
        kind: "proxy",
        name: "RPC task",
        enabled: false,
        prompt: "process",
      },
    });
    expect(taskSnapshot.tasks).toHaveLength(1);
    const deleted = await client.manageWecomChannel({ action: "deleteBot", botKey });
    expect(deleted.tasks).toEqual([]);
    expect(deleted.bots).toEqual([]);
    expect(existsSync(secondFile)).toBe(false);
    expect((await client.getWecomStatus()).status?.state).toBe("unconfigured");
    const saved = await client.setWecomConfig({
      botId: "local-rpc-bot",
      secret: "isolated-rpc-secret",
      enabled: false,
    });
    expect(saved.error).toBeNull();
    expect(saved.config).toMatchObject({ botId: "local-rpc-bot", hasSecret: true });
    expect(JSON.stringify(saved)).not.toContain("isolated-rpc-secret");
    const file = path.join(host.paseoHome, "channels", "wecom.json");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(file, "utf8")).config.secret).toBe("isolated-rpc-secret");
    expect(
      (await client.manageWecomChannel({ action: "list" })).bots.map((bot) => bot.botKey),
    ).toEqual(["legacy"]);
    const rejected = await client.applyWecomBot({ provider: "unavailable", cwd: os.tmpdir() });
    expect(rejected.error).toBeTruthy();
    expect((await client.getWecomStatus()).status?.state).toBe("disabled");
  } finally {
    await client.close();
    await host.close();
  }
});

it("real native AgentManager, local WebSocket, approvals and durable files form the execution path", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "wecom-native-"));
  const paseoHome = path.join(root, ".paseo");
  const projectId = generateProjectId();
  const cwd = path.join(paseoHome, "projects", projectId);
  const workspaceId = generateWorkspaceId();
  const timestamp = new Date().toISOString();
  await mkdir(cwd, { recursive: true });
  await mkdir(path.join(paseoHome, "projects"), { recursive: true });
  const projectFile = path.join(paseoHome, "projects", "projects.json");
  await writeFile(
    projectFile,
    JSON.stringify([
      createPersistedProjectRecord({
        projectId,
        rootPath: null,
        kind: "non_git",
        displayName: "WeCom native",
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
    ]),
  );
  await writeFile(
    path.join(paseoHome, "projects", "workspaces.json"),
    JSON.stringify([
      createPersistedWorkspaceRecord({
        projectId,
        workspaceId,
        cwd,
        kind: "directory",
        displayName: "WeCom native",
        createdAt: timestamp,
        updatedAt: timestamp,
        background: false,
      }),
    ]),
  );
  const logger = pino({ level: "silent" });
  const clients = createTestAgentClients();
  const provider = new ProviderSnapshotManager({ logger, extraClients: clients });
  let host: Awaited<ReturnType<typeof createTestPaseoDaemon>> | undefined;
  let service: WecomChannelService | undefined;
  let management: WecomChannelManagement | undefined;
  let server: WebSocketServer | undefined;
  try {
    host = await createTestPaseoDaemon({
      paseoHomeRoot: root,
      cleanup: false,
      agentClients: clients,
      mcpEnabled: false,
      pluginsEnabled: false,
    });
    const native = host.daemon;
    expect(JSON.parse(await readFile(projectFile, "utf8"))[0]).toMatchObject({
      projectId,
      archivedAt: null,
    });
    const projectRegistry = new FileBackedProjectRegistry(projectFile, logger);
    let loadGate: Promise<void> | undefined;
    let onLoad: (() => void) | undefined;
    const execution = createWecomPaseoExecution({
      paseoHome,
      manager: native.agentManager,
      getStoredAgent: (id) => native.agentStorage.get(id),
      getProject: (id) => projectRegistry.get(id),
      validateAgentConfiguration: (input) => provider.validateAgentConfiguration(input),
      ensureLoaded: async (id) => {
        onLoad?.();
        await loadGate;
        return ensureUnarchivedAgentLoaded(id, {
          agentManager: native.agentManager,
          agentStorage: native.agentStorage,
          logger,
        });
      },
      createAgent: (input) =>
        createAgentCommand(
          {
            agentManager: native.agentManager,
            agentStorage: native.agentStorage,
            logger,
            providerSnapshotManager: provider,
            projectRegistry,
            ensureWorkspaceForCreate: async () => workspaceId,
          },
          input,
        ),
    });
    server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const port = (server.address() as { port: number }).port;
    let peer: WebSocket | undefined;
    const frames: TestFrame[] = [];
    server.on("connection", (socket) => {
      peer = socket;
      socket.on("message", (raw) => {
        const frame = JSON.parse(raw.toString());
        frames.push(frame);
        socket.send(JSON.stringify({ headers: frame.headers, errcode: 0 }));
      });
    });
    const store = new WecomChannelStore({ paseoHome, logger });
    service = new WecomChannelService({
      store,
      paseoHome,
      logger,
      execution,
      authorize: async () => ({
        authUrl: "https://work.weixin.qq.com/ai/qc/auth",
        expiresAt: Date.now() + 300000,
        waitForCredentials: async () => ({ botId: "native-bot", secret: "local-only-secret" }),
        cancel() {},
      }),
      transportOptions: {
        socketFactory: () => new WebSocket(`ws://127.0.0.1:${port}`),
        authTimeoutMs: 1000,
        ackTimeoutMs: 500,
      },
    });
    function message(text: string, id: string, userId = "native-owner") {
      peer!.send(
        JSON.stringify({
          cmd: "aibot_msg_callback",
          headers: { req_id: `req-${id}` },
          body: {
            aibotid: "native-bot",
            msgid: id,
            chattype: "single",
            from: { userid: userId },
            msgtype: "text",
            text: { content: text },
          },
        }),
      );
    }
    function click(card: PermissionCard, index: number, userId = "native-owner") {
      peer!.send(
        JSON.stringify({
          cmd: "aibot_event_callback",
          headers: { req_id: randomUUID() },
          body: {
            aibotid: "native-bot",
            msgid: randomUUID(),
            chattype: "single",
            from: { userid: userId },
            event: {
              eventtype: "template_card_event",
              task_id: card.task_id,
              event_key: card.button_list[index].key,
            },
          },
        }),
      );
    }
    const input = {
      name: "Native verification",
      projectId,
      provider: "codex",
      model: "gpt-5.4-mini",
    };
    await execution.validate(input);
    const application = await service.apply(input, "local-manager", () => true);
    await vi.waitFor(
      () =>
        expect(service!.getApplication(application.id, "local-manager").status).toBe(
          "needs_pairing",
        ),
      { timeout: 10000 },
    );
    message(service.getApplication(application.id, "local-manager").pairingCode!, "pair");
    await vi.waitFor(() => expect(service!.getStatus().state).toBe("connected"));
    expect(native.agentManager.listAgents()).toHaveLength(0);
    message('printf "ok" > denied.txt', "unauthorized", "intruder");
    await vi.waitFor(() =>
      expect(frames.some((frame) => frame.body?.stream?.content?.includes("access denied"))).toBe(
        true,
      ),
    );
    expect(native.agentManager.listAgents()).toHaveLength(0);
    expect(existsSync(path.join(cwd, "denied.txt"))).toBe(false);

    message('printf "ok" > approved.txt', "approve");
    await vi.waitFor(
      () =>
        expect(frames.filter((frame) => frame.body?.template_card?.button_list)).toHaveLength(1),
      { timeout: 10000 },
    );
    const first = frames.find((frame) => frame.body?.template_card?.button_list)!.body!
      .template_card!;
    const agent = native.agentManager.listAgents()[0]!;
    expect(agent.workspaceId).toBe(workspaceId);
    expect(agent.background).toBe(false);
    expect(native.agentManager.getPendingPermissions(agent.id)).toHaveLength(1);
    expect(existsSync(path.join(cwd, "approved.txt"))).toBe(false);
    click(first, 0, "intruder");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(existsSync(path.join(cwd, "approved.txt"))).toBe(false);
    click(first, 0);
    await vi.waitFor(() => expect(existsSync(path.join(cwd, "approved.txt"))).toBe(true));
    await vi.waitFor(() =>
      expect(
        frames.some(
          (frame) => frame.headers?.req_id === "req-approve" && frame.body?.stream?.finish,
        ),
      ).toBe(true),
    );
    expect(await readFile(path.join(cwd, "approved.txt"), "utf8")).toBe("ok");
    message('printf "ok" > approved.txt', "approve");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(frames.filter((frame) => frame.body?.template_card?.button_list)).toHaveLength(1);
    message('printf "ok" > refused.txt', "refuse");
    await vi.waitFor(() =>
      expect(frames.filter((frame) => frame.body?.template_card?.button_list)).toHaveLength(2),
    );
    const second = frames.filter((frame) => frame.body?.template_card?.button_list)[1]!.body!
      .template_card!;
    click(second, 1);
    await vi.waitFor(() =>
      expect(
        frames.some(
          (frame) => frame.headers?.req_id === "req-refuse" && frame.body?.stream?.finish,
        ),
      ).toBe(true),
    );
    expect(existsSync(path.join(cwd, "refused.txt"))).toBe(false);
    expect(native.agentManager.listAgents()).toHaveLength(1);
    management = new WecomChannelManagement({
      paseoHome,
      logger,
      execution,
      legacyStore: store,
      legacyService: service,
    });
    await management.manage(
      {
        action: "saveTask",
        task: {
          id: "native-proxy",
          botKey: "legacy",
          kind: "proxy",
          name: "Native proxy",
          enabled: true,
          prompt: "Handle the following request; ask approval before writing files.",
          projectId,
          provider: "codex",
          model: "gpt-5.4-mini",
        },
      },
      "local-manager",
      () => true,
    );
    message('printf "ok" > automated.txt', "automated");
    await vi.waitFor(
      () =>
        expect(frames.filter((frame) => frame.body?.template_card?.button_list)).toHaveLength(3),
      { timeout: 10000 },
    );
    const automationCard = frames.filter((frame) => frame.body?.template_card?.button_list)[2]!
      .body!.template_card!;
    expect(existsSync(path.join(cwd, "automated.txt"))).toBe(false);
    click(automationCard, 0);
    await vi.waitFor(() => expect(existsSync(path.join(cwd, "automated.txt"))).toBe(true));
    await vi.waitFor(async () =>
      expect(
        (await management!.manage({ action: "listLogs" }, "local-manager", () => true)).logs[0]!
          .status,
      ).toBe("completed"),
    );
    const automationLog = (
      await management.manage({ action: "listLogs" }, "local-manager", () => true)
    ).logs[0]!;
    expect(automationLog.agentId).toBeTruthy();
    expect(await native.agentStorage.get(automationLog.agentId!)).not.toBeNull();
    expect(await readFile(path.join(cwd, "automated.txt"), "utf8")).toBe("ok");
    const metadata = path.join(paseoHome, "channels", "wecom", "management.json");
    expect((await stat(metadata)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(metadata, "utf8")).logs[0].agentId).toBe(
      automationLog.agentId,
    );
    let releaseLoad!: () => void;
    loadGate = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });
    const loading = new Promise<void>((resolve) => {
      onLoad = resolve;
    });
    message('printf "ok" > revoked.txt', "revoked-before-dispatch");
    await loading;
    await service.configure({ allowedUsers: [] });
    releaseLoad();
    await vi.waitFor(() =>
      expect(native.agentManager.getPendingPermissions(agent.id)).toHaveLength(0),
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(frames.filter((frame) => frame.body?.template_card?.button_list)).toHaveLength(3);
    expect(existsSync(path.join(cwd, "revoked.txt"))).toBe(false);
    await native.agentManager.flush();
    const runtimeFile = path.join(paseoHome, "channels", "wecom", "runtime.json");
    const state = JSON.parse(await readFile(runtimeFile, "utf8"));
    expect(Object.values(state.bindings)).toEqual([]);
    expect(state.messages[JSON.stringify(["native-bot", "approve"])].state).toBe("completed");
    expect((await stat(store.getFilePath())).mode & 0o777).toBe(0o600);
    expect((await stat(runtimeFile)).mode & 0o777).toBe(0o600);
    expect(await native.agentStorage.get(agent.id)).not.toBeNull();
    const allowedUsers = store.getConfig()?.allowedUsers;
    expect(service.getApplication(application.id, "local-manager").status).toBe("completed");
    await service.remove(() => true);
    expect(store.getConfig()).toBeNull();
    expect(store.getSecret()).toBeNull();
    expect(service.getStatus().state).toBe("unconfigured");
    expect(service.getApplication(application.id, "local-manager").status).toBe("completed");
    await writeFile(
      "/tmp/paseo-wecom-channel-parity-native-evidence-20261211.json",
      JSON.stringify(
        {
          daemonPort: host.port,
          localWecomPort: port,
          agentId: agent.id,
          workspaceId,
          allowedUsers,
          completedApplicationRemoved: store.getConfig() === null,
          approvedFile: await readFile(path.join(cwd, "approved.txt"), "utf8"),
          deniedFileExists: existsSync(path.join(cwd, "refused.txt")),
          unauthorizedFileExists: existsSync(path.join(cwd, "denied.txt")),
          revokedBeforeDispatchFileExists: existsSync(path.join(cwd, "revoked.txt")),
          persistentAgent: Boolean(await native.agentStorage.get(agent.id)),
          automationLog,
          automatedFile: await readFile(path.join(cwd, "automated.txt"), "utf8"),
          managementFileMode: (await stat(metadata)).mode & 0o777,
          credentialFileMode: (await stat(store.getFilePath())).mode & 0o777,
          runtimeFileMode: (await stat(runtimeFile)).mode & 0o777,
          messageStates: state.messages,
          provider: "existing scripted provider; real native AgentManager and physical filesystem",
        },
        null,
        2,
      ),
    );
  } finally {
    await management?.stop();
    await service?.stop();
    if (server)
      await new Promise<void>((resolve) => {
        server!.clients.forEach((socket) => socket.terminate());
        server!.close(() => resolve());
      });
    await host?.close();
    await provider.shutdown();
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
