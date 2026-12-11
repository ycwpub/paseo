import type {
  WecomApplicationOptions,
  WecomBotApplication,
  WecomChannelConfig,
} from "@getpaseo/protocol/messages";

interface ApplicationResult {
  application: WecomBotApplication | null;
  error: string | null;
}
export interface WecomOnboardingClient {
  applyWecomBot(
    options?: WecomApplicationOptions,
    onLateApplication?: (application: WecomBotApplication) => void,
  ): Promise<ApplicationResult>;
  getWecomBotApplication(options: { applicationId: string }): Promise<ApplicationResult>;
  retryWecomBotApplication(options: { applicationId: string }): Promise<ApplicationResult>;
  cancelWecomBotApplication(options: { applicationId: string }): Promise<ApplicationResult>;
}
export interface WecomChoice {
  id: string;
  label: string;
}
export interface WecomCatalog {
  ready: boolean;
  projects: (WecomChoice & { cwd: string })[];
  providers: (WecomChoice & {
    models: (WecomChoice & { thinkingOptions?: WecomChoice[] })[];
    modes?: WecomChoice[];
  })[];
}
export interface WecomDisplay {
  label: string;
  description?: string;
}
export function wecomOnboardingTitle(config?: WecomChannelConfig | null): string {
  if (config?.ownerUserId) return "续办申请";
  return config?.botId ? "绑定本人身份" : "一键申请机器人";
}
export function canRetryWecomApplication(application: WecomBotApplication): boolean {
  return (
    application.status !== "completed" &&
    (application.retryable || (application.status === "waiting_scan" && !application.botId))
  );
}
export interface WecomOnboardingState {
  name: string;
  projectId: string | null;
  projectDisplay: WecomDisplay | null;
  provider: string | null;
  providerDisplay: WecomDisplay | null;
  model: string | null;
  modelDisplay: WecomDisplay | null;
  modeId: string | null;
  thinkingOptionId: string | null;
  catalog: WecomCatalog;
  application: WecomBotApplication | null;
  busy: boolean;
  closed: boolean;
  error: string | null;
  existing: boolean;
}
const terminal = new Set<WecomBotApplication["status"]>([
  "completed",
  "failed",
  "cancelled",
  "expired",
]);

export function openWecomOnboarding(input: {
  client: WecomOnboardingClient;
  config?: WecomChannelConfig | null;
}) {
  const { client, config } = input;
  let state: WecomOnboardingState = {
    name: config?.name ?? "",
    projectId: config?.projectId ?? null,
    projectDisplay: null,
    provider: config?.provider ?? null,
    providerDisplay: null,
    model: config?.model ?? null,
    modelDisplay: null,
    modeId: config?.modeId ?? null,
    thinkingOptionId: config?.thinkingOptionId ?? null,
    catalog: { ready: false, projects: [], providers: [] },
    application: null,
    busy: false,
    closed: false,
    error: null,
    existing: Boolean(config?.botId),
  };
  const listeners = new Set<() => void>();
  let generation = 0;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let ownedId: string | null = null;
  let keepTask = false;
  let qrDeadline: number | null = null;
  const cancelled = new Set<string>();
  const publish = (patch: Partial<WecomOnboardingState>) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };
  const stopPoll = () => {
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = null;
  };
  const cancel = (applicationId: string) => {
    if (cancelled.has(applicationId)) return;
    cancelled.add(applicationId);
    void client.cancelWecomBotApplication({ applicationId }).catch(() => {});
  };
  const current = (version: number) => !state.closed && generation === version;
  function lateApplication(application: WecomBotApplication, version: number) {
    if (!current(version)) {
      if (!keepTask && (state.closed || application.id !== ownedId)) cancel(application.id);
      return;
    }
    if (!ownedId || ownedId === application.id) {
      stopPoll();
      adopt(application, version);
    }
  }

  // Keep the raw promise observed after timeout/close so a late task can still be cancelled.
  async function request(
    operation: () => Promise<ApplicationResult>,
    version: number,
  ): Promise<WecomBotApplication | null> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const raw = operation().then((result) => {
      if ((!current(version) || timedOut) && result.application && !result.error)
        lateApplication(result.application, version);
      return result;
    });
    try {
      const result = await Promise.race([
        raw,
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => {
            timedOut = true;
            reject(new Error("主机请求超时，请重试或续办"));
          }, 10_000);
        }),
      ]);
      if (!current(version)) return null;
      if (result.error) throw new Error(result.error);
      if (!result.application) throw new Error("未找到申请任务，请确认任务 ID 和主机身份");
      if (ownedId && result.application.id !== ownedId) throw new Error("申请任务 ID 不匹配");
      return result.application;
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  }
  function adopt(application: WecomBotApplication, version: number) {
    if (!current(version)) return;
    ownedId = application.id;
    if (application.status === "waiting_scan" && qrDeadline === null)
      qrDeadline = Date.now() + 300_000;
    publish({ application, busy: false, error: null });
    if (!terminal.has(application.status)) {
      pollTimer = setTimeout(() => {
        pollTimer = null;
        void poll(version);
      }, 3000);
    }
  }
  function fail(reason: unknown, version: number) {
    if (current(version))
      publish({ busy: false, error: reason instanceof Error ? reason.message : String(reason) });
  }
  async function poll(version: number) {
    if (!current(version) || !ownedId) return;
    const application = state.application;
    if (
      application?.status === "waiting_scan" &&
      Date.now() >= Math.min(application.expiresAt ?? Infinity, qrDeadline ?? Infinity)
    ) {
      publish({
        busy: false,
        error: null,
        application: {
          ...application,
          status: "expired",
          qrUrl: null,
          message: "二维码已过期",
          retryable: true,
        },
      });
      return;
    }
    try {
      const result = await request(
        () => client.getWecomBotApplication({ applicationId: ownedId! }),
        version,
      );
      if (result) adopt(result, version);
    } catch (reason) {
      fail(reason, version);
      if (current(version) && state.application && !terminal.has(state.application.status)) {
        pollTimer = setTimeout(() => {
          pollTimer = null;
          void poll(version);
        }, 3000);
      }
    }
  }
  function options(): WecomApplicationOptions {
    if (config?.ownerUserId) throw new Error("此机器人已绑定身份，不能重新配对");
    if (state.existing && config?.provider && (config.cwd || config.projectId))
      return existingOptions();
    return selectedOptions();
  }
  function existingOptions(): WecomApplicationOptions {
    return {
      existing: true,
      name: state.name.trim() || undefined,
      projectId: config?.projectId,
      provider: config?.provider,
      model: config?.model,
      modeId: state.modeId ?? undefined,
      thinkingOptionId: state.thinkingOptionId ?? undefined,
      cwd: config?.cwd,
    };
  }
  function selectedOptions(): WecomApplicationOptions {
    if (!state.catalog.ready) throw new Error("等待 Project 和 Agent 配置加载完成");
    const project = state.catalog.projects.find((entry) => entry.id === state.projectId);
    if (!project) throw new Error("请选择此主机的 Project");
    const provider = state.catalog.providers.find((entry) => entry.id === state.provider);
    if (!provider) throw new Error("请选择可用 Agent / Provider");
    if (state.model && !provider.models.some((entry) => entry.id === state.model))
      throw new Error("请选择此 Agent 支持的模型");
    return {
      ...(state.name.trim() ? { name: state.name.trim() } : {}),
      projectId: project.id,
      cwd: project.cwd,
      provider: provider.id,
      ...(state.model ? { model: state.model } : {}),
      ...(state.modeId ? { modeId: state.modeId } : {}),
      ...(state.thinkingOptionId ? { thinkingOptionId: state.thinkingOptionId } : {}),
      ...(state.existing ? { existing: true } : {}),
    };
  }
  const edit = (patch: Partial<WecomOnboardingState>) => {
    if (!state.closed && !state.busy && !ownedId) publish({ ...patch, error: null });
  };
  function finish(keep: boolean) {
    if (state.closed) return;
    keepTask = keep;
    generation++;
    stopPoll();
    if (!keep && ownedId && state.application?.status !== "completed") cancel(ownedId);
    publish({ closed: true, busy: false, application: null });
  }
  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    applyCatalog(catalog: WecomCatalog) {
      if (!state.closed && JSON.stringify(state.catalog) !== JSON.stringify(catalog))
        publish({ catalog });
    },
    setName(name: string) {
      edit({ name });
    },
    setProject(projectId: string, projectDisplay: WecomDisplay) {
      edit({ projectId, projectDisplay });
    },
    setProvider(provider: string, providerDisplay: WecomDisplay) {
      edit({
        provider,
        providerDisplay,
        model: null,
        modelDisplay: null,
        modeId: null,
        thinkingOptionId: null,
      });
    },
    setModel(model: string, modelDisplay: WecomDisplay) {
      edit({ model, modelDisplay, thinkingOptionId: null });
    },
    setMode(modeId: string) {
      edit({ modeId: modeId || null });
    },
    setThinking(thinkingOptionId: string) {
      edit({ thinkingOptionId: thinkingOptionId || null });
    },
    async start() {
      if (state.closed || state.busy || ownedId) return;
      const version = ++generation;
      try {
        const applicationOptions = options();
        publish({ busy: true, error: null });
        const result = await request(
          () =>
            client.applyWecomBot(applicationOptions, (application) =>
              lateApplication(application, version),
            ),
          version,
        );
        if (result) adopt(result, version);
      } catch (reason) {
        fail(reason, version);
      }
    },
    async retry() {
      if (
        state.closed ||
        state.busy ||
        !ownedId ||
        !state.application ||
        !canRetryWecomApplication(state.application)
      )
        return;
      stopPoll();
      qrDeadline = null;
      const applicationId = ownedId;
      const version = ++generation;
      publish({
        busy: true,
        error: null,
        application: state.application
          ? { ...state.application, qrUrl: null, pairingCode: null }
          : null,
      });
      try {
        const result = await request(
          () => client.retryWecomBotApplication({ applicationId }),
          version,
        );
        if (result) adopt(result, version);
      } catch (reason) {
        fail(reason, version);
      }
    },
    async refresh() {
      if (state.closed || state.busy || !ownedId) return;
      stopPoll();
      const version = ++generation;
      publish({ busy: true, error: null });
      await poll(version);
    },
    async resume(applicationId: string) {
      if (state.closed || state.busy || ownedId) return;
      if (!applicationId.trim()) {
        publish({ error: "请输入申请任务 ID" });
        return;
      }
      const version = ++generation;
      publish({ busy: true, error: null });
      try {
        const result = await request(
          () => client.getWecomBotApplication({ applicationId: applicationId.trim() }),
          version,
        );
        if (result) adopt(result, version);
      } catch (reason) {
        fail(reason, version);
      }
    },
    close() {
      finish(false);
    },
    continueLater() {
      if (!ownedId || state.busy) return null;
      const id = ownedId;
      finish(true);
      return id;
    },
  };
}
export type WecomOnboardingModel = ReturnType<typeof openWecomOnboarding>;
