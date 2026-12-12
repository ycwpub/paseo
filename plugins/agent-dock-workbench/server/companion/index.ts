import path from "node:path";
import { setInterval, clearInterval } from "node:timers";
import { z } from "zod";
import type { PaseoApi } from "@getpaseo/plugin/server";
import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import {
  companionCommandSchema,
  companionCommandRpc,
  companionSnapshotRpc,
  checkSchema,
} from "../../shared/companion.js";
import { workbenchDirectory } from "../store.js";
import { CompanionService } from "./service.js";
import { PetStore, contributePetHandlers } from "./pets.js";
import { registerBoardsTaskAdapter } from "../boards/index.js";

export interface CompanionContributionOptions {
  service?: CompanionService;
  directory?: string;
  intervalMs?: number;
}

export function contributeCompanion(
  server: PluginServerContext,
  options: CompanionContributionOptions = {},
): () => void {
  const directory = options.directory ?? workbenchDirectory(server);
  const pets = new PetStore(directory);
  const startupPaseo = server.paseo ?? options.service?.paseo;
  if (!startupPaseo) throw new Error("请升级到支持启动期原生 SDK 的 Paseo daemon");
  const service =
    options.service ??
    new CompanionService({
      file: path.join(directory, "companion.json"),
      paseo: startupPaseo,
      native: server.native,
    });
  let disposed = false;
  // Recovery opens native sessions; their hooks must not await recovery itself.
  const initialized = service.snapshot();
  const ready = initialized.then(() => (disposed ? undefined : service.recover()));
  void ready.catch((error) => console.error("Companion 恢复失败", String(error)));
  const adapters = new Map<PaseoApi, () => void>();
  const get = (paseo: PaseoApi) => {
    if (disposed) throw new Error("Companion 已停止");
    if (!adapters.has(paseo)) {
      const current = service;
      adapters.set(
        paseo,
        registerBoardsTaskAdapter(paseo, {
          snapshot: async () => {
            await ready;
            return current.snapshot();
          },
          command: async (input) => {
            await ready;
            return current.command(input);
          },
        }),
      );
    }
    return service;
  };
  get(startupPaseo);
  server.handle(companionSnapshotRpc, async (_input, { paseo }) => {
    const current = get(paseo);
    await ready;
    return current.snapshot();
  });
  server.handle(companionCommandRpc, async (input, { paseo }) => {
    const current = get(paseo);
    await ready;
    return current.command(input);
  });
  contributePetHandlers(server, pets);

  const commandTool = defineAgentTool({
    name: "companion_command",
    description:
      "协调原生任务、逐项验收、条件监听草案、待确认外发和交接提案。用户停止、外发、权限和交接不可自行制造用户同意。",
    input: companionCommandSchema,
    async execute(input, { agent, paseo, signal }) {
      signal?.throwIfAborted();
      const current = get(paseo);
      await ready;
      if ((await current.snapshot()).mainAgentId !== agent.id)
        throw new Error("仅主 Agent 可协调任务，子 Agent 不得自行验收");
      return { structuredContent: await current.command(input, "agent") };
    },
  });
  const snapshotTool = defineAgentTool({
    name: "companion_status",
    description: "读取当前受管工作、验收条件、待确认项与生命周期。",
    input: z.object({}),
    async execute(_input, { agent, paseo }) {
      await ready;
      const state = await get(paseo).snapshot();
      if (state.mainAgentId !== agent.id) throw new Error("仅主 Agent 可读取协调状态");
      return { structuredContent: state };
    },
  });
  const submitTool = defineAgentTool({
    name: "companion_submit",
    description: "提交自己任务的验收证据，交由主 Agent 或用户验收，不能自行通过。",
    input: z.object({ checks: z.array(checkSchema), note: z.string() }),
    async execute(input, { agent, paseo }) {
      const current = get(paseo);
      await ready;
      await current.mutate((state) => {
        const task = state.tasks.find(
          (item) =>
            item.agentId === agent.id &&
            item.ownerAgentId === state.mainAgentId &&
            item.state === "running",
        );
        if (!task || task.pausedAt) throw new Error("不存在可提交的运行任务");
        task.checks = input.checks;
        task.notes = [task.notes, input.note].filter(Boolean).join("\n");
        task.updatedAt = current.stamp();
      });
      return { text: "证据已记录，轮次结束后进入待验收，不代表已通过。" };
    },
  });
  const removers = [
    server.addHook("agent.open.before", async ({ request }, { paseo }) => {
      await initialized;
      const current = get(paseo);
      const state = await current.snapshot();
      if (request.purpose === "history") return;
      if (request.agentId === state.mainAgentId)
        return {
          ...request,
          tools: [...request.tools, commandTool, snapshotTool],
          appendSystemPrompt: [
            ...(request.appendSystemPrompt ?? []),
            await current.coordinatorContext(),
          ],
        };
      const task = state.tasks.find(
        (item) =>
          item.agentId === request.agentId &&
          item.ownerAgentId === state.mainAgentId &&
          !item.releasedAgentId,
      );
      if (task)
        return {
          ...request,
          tools: [...request.tools, submitTool],
          appendSystemPrompt: [
            ...(request.appendSystemPrompt ?? []),
            `你负责任务 ${task.title}。验收条件：${task.doneWhen.join("；")}。不得自行验收或恢复用户已停止的任务。`,
          ],
        };
    }),
    server.addHook("agent.turn.before", async ({ agent, turnId }, { paseo }) => {
      await initialized;
      const current = get(paseo);
      const state = await current.snapshot();
      const task = state.tasks.find(
        (item) => item.agentId === agent.id && item.state === "running",
      );
      if (!task || !turnId) return;
      const timeline = await paseo.agents
        .ref(agent.id)
        .timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
      const user = timeline.entries.findLast(
        (entry) => entry.turnId === turnId && entry.item.type === "user_message",
      );
      if (
        user?.item.type === "user_message" &&
        /^(?:先停(?:一下)?|停止(?:任务)?|暂停(?:任务)?|不要继续|stop|pause)[。！!\s]*$/i.test(
          user.item.text.trim(),
        )
      ) {
        await current.pauseTask(task.id, user.item.text);
        await paseo.agents.ref(agent.id).reload();
      }
    }),
    server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
      await initialized;
      const current = get(paseo);
      const state = await current.snapshot();
      if (state.mainAgentId !== agent.id && !state.tasks.some((task) => task.agentId === agent.id))
        return;
      let messageId: string | null = null;
      let summary: string | undefined;
      if (turnId) {
        const timeline = await paseo.agents
          .ref(agent.id)
          .timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
        const user = timeline.entries.findLast(
          (entry) => entry.turnId === turnId && entry.item.type === "user_message",
        );
        const reply = timeline.entries.findLast(
          (entry) => entry.turnId === turnId && entry.item.type === "assistant_message",
        );
        if (user?.item.type === "user_message")
          messageId = user.item.messageId ?? user.item.clientMessageId ?? null;
        if (reply?.item.type === "assistant_message") summary = reply.item.text.slice(0, 16000);
      }
      await current.onTurn(agent.id, turnId, outcome, messageId, summary);
    }),
    server.addHook("agent.permission.before", async ({ agent, request }, { paseo }) => {
      await initialized;
      const current = get(paseo);
      await current.mutate((state) => {
        if (
          state.mainAgentId !== agent.id &&
          !state.tasks.some((item) => item.agentId === agent.id) &&
          !state.sideChats.some((item) => item.agentId === agent.id)
        )
          return;
        if (
          !state.permissions.some(
            (item) => item.agentId === agent.id && item.requestId === request.id,
          )
        )
          state.permissions.push({
            agentId: agent.id,
            requestId: request.id,
            title: request.title ?? "原生权限请求",
            createdAt: current.stamp(),
          });
      });
    }),
    server.addHook("agent.permission.after", async ({ agent, requestId }, { paseo }) => {
      await initialized;
      await get(paseo).mutate((state) => {
        state.permissions = state.permissions.filter(
          (item) => item.agentId !== agent.id || item.requestId !== requestId,
        );
      });
    }),
    server.addHook("agent.archive.after", async ({ agent }, { paseo }) => {
      await initialized;
      const current = get(paseo);
      if ((await current.snapshot()).mainAgentId === agent.id) {
        await current.mutate((state) => {
          const main = current.main(state);
          main.state = "released";
          main.retiredAt = current.stamp();
          delete state.mainAgentId;
        });
        await current.signal(
          "main_archived",
          "主 Agent 从原生入口归档",
          "已归档的主 Agent 不再参与协调，请用户重新认领。",
        );
      }
      for (const task of (await current.snapshot()).tasks)
        if (task.agentId === agent.id && task.state === "running")
          await current.pauseTask(task.id, "Agent 已归档");
    }),
  ];
  let ticking = false;
  const timer = setInterval(() => {
    if (disposed || ticking) return;
    ticking = true;
    void ready
      .then(() => (disposed ? undefined : service.tick()))
      .catch((error) => console.error("Companion 后台检查失败", String(error)))
      .finally(() => {
        ticking = false;
      });
  }, options.intervalMs ?? 10000);
  return () => {
    disposed = true;
    clearInterval(timer);
    service.abort.abort();
    for (const remove of adapters.values()) remove();
    adapters.clear();
    for (const remove of removers.toReversed()) remove();
  };
}
