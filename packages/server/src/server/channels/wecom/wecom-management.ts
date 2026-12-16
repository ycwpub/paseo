import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import type pino from "pino";
import {
  WecomManagementOperationSchema,
  type WecomManagementOperation,
  type WecomManagementSnapshot,
  type WecomBotApplication,
} from "@getpaseo/protocol/messages";
import {
  WecomChannelStore,
  normalizeWecomConfigurationUpdate,
  type ConfigureWecomChannelInput,
  type WecomChannelPublicConfig,
} from "./wecom-channel-store.js";
import { WecomChannelService, type WecomChannelServiceOptions } from "./wecom-channel-service.js";
import type { WecomExecutionPort } from "./wecom-execution-port.js";
import { WecomManagementStore } from "./wecom-management-store.js";
import { WecomAutomation, wecomTaskExecution } from "./wecom-automation.js";
import { validateWecomTaskRules } from "./wecom-automation-rules.js";

interface Bot {
  home: string;
  store: WecomChannelStore;
  service: WecomChannelService;
}
export class WecomChannelManagement {
  private readonly state: WecomManagementStore;
  private readonly automation: WecomAutomation;
  private readonly bots = new Map<string, Bot>();
  private initialization?: Promise<void>;
  private mutations: Promise<unknown> = Promise.resolve();
  private stopped = false;
  constructor(
    private readonly options: {
      paseoHome: string;
      logger: pino.Logger;
      execution: WecomExecutionPort;
      legacyStore: WecomChannelStore;
      legacyService: WecomChannelService;
      serviceOptions?: Partial<WecomChannelServiceOptions>;
      onChanged?: () => void;
    },
  ) {
    this.state = new WecomManagementStore(options.paseoHome);
    this.automation = new WecomAutomation({
      home: path.join(options.paseoHome, "channels", "wecom"),
      state: this.state,
      execution: options.execution,
      changed: options.onChanged,
    });
    this.attach("legacy", {
      home: options.paseoHome,
      store: options.legacyStore,
      service: options.legacyService,
    });
  }
  private attach(key: string, bot: Bot): Bot {
    bot.service.routeMessage = (message, transport, current) =>
      this.automation.message(key, bot.store, message, transport, current);
    bot.service.routeCard = (event, transport) => this.automation.card(event, transport);
    bot.service.onExecutionChanged = async () => {
      this.automation.invalidate(undefined, key);
      for (const task of this.state.state.tasks)
        if (task.botKey === key)
          this.state.state.revisions[task.id] = WecomAutomation.newRevision();
      await this.state.save();
    };
    this.bots.set(key, bot);
    return bot;
  }
  private create(key: string): Bot {
    const home = path.join(this.options.paseoHome, "channels", "wecom", "bots", key);
    const store = new WecomChannelStore({ paseoHome: home, logger: this.options.logger });
    const service = new WecomChannelService({
      ...this.options.serviceOptions,
      paseoHome: home,
      logger: this.options.logger,
      execution: this.options.execution,
      store,
      onChanged: this.options.onChanged,
    });
    return this.attach(key, { home, store, service });
  }
  private load(): Promise<void> {
    return (this.initialization ??= this.loadState());
  }
  private async loadState(): Promise<void> {
    await this.state.initialize();
    for (const key of this.state.state.botKeys) {
      if (key === "legacy" || this.bots.has(key)) throw new Error("wecom_bot_registry_invalid");
      this.create(key);
    }
  }
  async initialize(): Promise<void> {
    await this.load();
    await Promise.all([...this.bots.values()].map((bot) => bot.service.initialize()));
  }
  async sendScheduledText(
    botId: string,
    input: { chatId: string; text: string; requestId: string },
  ): Promise<{ messageId: null }> {
    await this.load();
    if (this.stopped) throw new Error("企业微信渠道已停止");
    return this.bot(botId).service.sendScheduledText(input);
  }
  private check(actor: string, authority: () => boolean): void {
    if (this.stopped || !actor || !authority()) throw new Error("wecom_management_required");
  }
  private bot(key: string): Bot {
    const bot = this.bots.get(key);
    if (!bot || (key === "legacy" && !this.state.state.legacy && !bot.store.getConfig()))
      throw new Error("wecom_bot_not_found");
    return bot;
  }
  private snapshot(application: WecomBotApplication | null = null): WecomManagementSnapshot {
    const bots = [...this.bots]
      .filter(([key, bot]) => key !== "legacy" || Boolean(bot.store.getConfig()))
      .map(([botKey, bot]) => ({
        botKey,
        config: bot.store.getConfig() ?? { botId: "", enabled: false, hasSecret: false },
        status: bot.service.getStatus(),
      }));
    return {
      requestId: "",
      error: null,
      bots,
      tasks: structuredClone(this.state.state.tasks),
      logs: structuredClone(this.state.state.logs.toReversed()),
      application,
    };
  }
  configureLegacy(
    input: ConfigureWecomChannelInput,
    canManage: () => boolean,
  ): Promise<WecomChannelPublicConfig> {
    // Legacy writes share the registry queue without requiring a registered legacy bot or actor.
    const work = this.mutations.then(async () => {
      await this.load();
      if (this.stopped || !canManage()) throw new Error("wecom_management_required");
      const bot = this.bots.get("legacy")!;
      this.checkDuplicateBot("legacy", input.botId?.trim() || bot.store.getConfig()?.botId);
      return bot.service.configure(input, canManage);
    });
    this.mutations = work.catch(() => {});
    return work;
  }
  private checkDuplicateBot(key: string, botId: string | undefined): void {
    if (
      botId &&
      [...this.bots].some(
        ([other, entry]) => other !== key && entry.store.getConfig()?.botId === botId,
      )
    )
      throw new Error("wecom_bot_duplicate");
  }
  async manage(
    input: WecomManagementOperation,
    actor: string,
    canManage: () => boolean,
  ): Promise<WecomManagementSnapshot> {
    this.check(actor, canManage);
    const operation = WecomManagementOperationSchema.parse(input);
    const work = this.mutations.then(async () => {
      await this.load();
      this.check(actor, canManage);
      const application = await this.execute(operation, actor, canManage);
      this.check(actor, canManage);
      return this.snapshot(application);
    });
    this.mutations = work.catch(() => {});
    return work;
  }
  private async execute(
    operation: WecomManagementOperation,
    actor: string,
    canManage: () => boolean,
  ): Promise<WecomBotApplication | null> {
    const check = () => this.check(actor, canManage);
    switch (operation.action) {
      case "list":
      case "listTasks":
      case "listLogs":
        return null;
      case "saveBot":
        await this.saveBot(operation, actor, canManage);
        return null;
      case "deleteBot":
        await this.deleteBot(operation.botKey, actor, canManage);
        return null;
      case "apply":
        return this.apply(operation, actor, canManage);
      case "application": {
        const key = this.state.state.applications[operation.applicationId];
        if (!key) throw new Error("wecom_application_not_found");
        const bot = this.bot(key);
        await bot.service.initialize();
        check();
        if (operation.command === "retry")
          return bot.service.retryApplication(operation.applicationId, actor, canManage);
        if (operation.command === "cancel")
          return bot.service.cancelApplication(operation.applicationId, actor);
        return bot.service.getApplication(operation.applicationId, actor);
      }
      case "saveTask":
        await this.saveTask(operation.task, actor, canManage);
        return null;
      case "deleteTask": {
        if (!this.state.state.tasks.some((row) => row.id === operation.taskId))
          throw new Error("wecom_task_not_found");
        this.automation.invalidate(operation.taskId);
        this.state.state.tasks = this.state.state.tasks.filter(
          (task) => task.id !== operation.taskId,
        );
        delete this.state.state.revisions[operation.taskId];
        await this.state.save();
        return null;
      }
    }
  }
  private async saveBot(
    operation: Extract<WecomManagementOperation, { action: "saveBot" }>,
    actor: string,
    canManage: () => boolean,
  ): Promise<void> {
    const check = () => this.check(actor, canManage);
    const key = operation.botKey ?? randomUUID();
    if (!operation.botKey && this.state.state.botKeys.length >= 100)
      throw new Error("wecom_bot_limit");
    const bot = operation.botKey ? this.bot(key) : this.create(key);
    try {
      const botId = operation.config.botId ?? bot.store.getConfig()?.botId;
      if (!botId) throw new Error("wecom_bot_id_required");
      this.checkDuplicateBot(key, botId);
      const config = normalizeWecomConfigurationUpdate(operation.config, bot.store.getConfig());
      if (config.enabled ?? bot.store.getConfig()?.enabled)
        await this.options.execution.validate({
          ...bot.store.getConfig(),
          ...config,
        });
      check();
      await bot.service.configure(config, canManage);
      check();
      if (!operation.botKey) this.state.state.botKeys.push(key);
      await this.state.save();
    } catch (error) {
      if (!operation.botKey) {
        this.bots.delete(key);
        await bot.service.stop();
        await rm(bot.home, { recursive: true, force: true });
      }
      throw error;
    }
  }
  private async deleteBot(botKey: string, actor: string, canManage: () => boolean): Promise<void> {
    const check = () => this.check(actor, canManage);
    const bot = this.bot(botKey);
    this.automation.invalidate(undefined, botKey);
    if (botKey === "legacy") {
      await bot.service.remove(canManage);
      check();
      this.state.state.legacy = false;
    } else {
      await bot.service.stop();
      check();
      this.bots.delete(botKey);
      this.state.state.botKeys = this.state.state.botKeys.filter((key) => key !== botKey);
    }
    const removed = this.state.state.tasks.filter((task) => task.botKey === botKey);
    this.state.state.tasks = this.state.state.tasks.filter((task) => task.botKey !== botKey);
    for (const task of removed) delete this.state.state.revisions[task.id];
    for (const [id, key] of Object.entries(this.state.state.applications))
      if (key === botKey) delete this.state.state.applications[id];
    await this.state.save();
    if (botKey !== "legacy") await rm(bot.home, { recursive: true, force: true });
  }
  private async apply(
    operation: Extract<WecomManagementOperation, { action: "apply" }>,
    actor: string,
    canManage: () => boolean,
  ): Promise<WecomBotApplication> {
    const check = () => this.check(actor, canManage);
    const key = operation.botKey ?? randomUUID();
    if (!operation.botKey && this.state.state.botKeys.length >= 100)
      throw new Error("wecom_bot_limit");
    const bot = operation.botKey ? this.bot(key) : this.create(key);
    let application: WecomBotApplication;
    try {
      application = await bot.service.apply(operation.options, actor, canManage);
      check();
    } catch (error) {
      if (!operation.botKey) {
        this.bots.delete(key);
        await bot.service.stop();
        await rm(bot.home, { recursive: true, force: true });
      }
      throw error;
    }
    if (!operation.botKey) this.state.state.botKeys.push(key);
    this.state.state.applications[application.id] = key;
    await this.state.save();
    return application;
  }
  private async saveTask(
    task: Extract<WecomManagementOperation, { action: "saveTask" }>["task"],
    actor: string,
    canManage: () => boolean,
  ): Promise<void> {
    const bot = this.bot(task.botKey);
    validateWecomTaskRules(task);
    const input = wecomTaskExecution(task, bot.store);
    if (task.enabled) await this.options.execution.validate(input);
    this.check(actor, canManage);
    wecomTaskExecution(task, bot.store);
    const old = this.state.state.tasks.findIndex((row) => row.id === task.id);
    if (old < 0 && this.state.state.tasks.length >= 500) throw new Error("wecom_task_limit");
    this.automation.invalidate(task.id);
    this.state.state.revisions[task.id] = WecomAutomation.newRevision();
    if (old >= 0) this.state.state.tasks[old] = task;
    else this.state.state.tasks.push(task);
    await this.state.save();
  }
  async stop(): Promise<void> {
    this.stopped = true;
    await this.mutations;
    await Promise.all([...this.bots.values()].map((bot) => bot.service.stop()));
    await this.automation.stop();
    await this.state.flush();
  }
}
