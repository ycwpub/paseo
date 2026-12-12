import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { setInterval, clearInterval } from "node:timers";
import { z } from "zod";
import {
  negotiateProviderCapabilities,
  requireProviderCapabilities,
  type ProviderConnection,
  type ProviderEvent,
  type ProviderInput,
  type ProviderRegistration,
  type ProviderSessionConfig,
  type ProviderError,
  type ProviderPersistence,
} from "@getpaseo/plugin/server/provider";
import { HerdrError, HerdrSocket, resolveSocketPath } from "./socket.js";
import { blockedChoices, cleanScreen, type BlockedChoice } from "./blocked.js";
import { terminal } from "../shared/terminal.js";
import { attachHerdrTerminal, type TerminalFrame, type TerminalHandle } from "./terminal-bridge.js";
import { HerdrSidecar, nativeIdSchema } from "./sidecar.js";
import {
  buildLaunch,
  shellCommand,
  unsupportedKind,
  HERDR_KINDS,
  HERDR_NATIVE_KINDS,
} from "./launch.js";
import { createManagedHerdr } from "./managed.js";

export { HERDR_NATIVE_KINDS } from "./launch.js";
const capabilities = [
  "prompt.message",
  "session.persistence",
  "session.list",
  "permission",
  "session.metrics",
  "permission.tool_policy",
  "session.title",
  "session.native_identity",
] as const;
const pongSchema = z.object({
  type: z.literal("pong"),
  protocol: z.literal(1),
  version: z.string(),
});
const agentSchema = z.object({
  pane_id: z.string(),
  workspace_id: z.string(),
  agent_status: z.enum(["idle", "working", "blocked", "done", "unknown"]),
  completion_seq: z.number().optional(),
  cwd: z.string().optional(),
  name: z.string().optional(),
  agent: z.string().optional(),
  agent_session: z.object({ value: z.string().optional() }).nullable().optional(),
});
const persistenceSchema = z.object({
  paneId: z.string().min(1),
  workspaceId: z.string().min(1),
  kind: z.enum(HERDR_KINDS),
  launchMode: z.enum(["native", "pane-shell"]).default("native"),
});
const catalog = {
  models: [],
  modes: HERDR_KINDS.map((id) => ({ id, label: id })),
  defaultMode: "codex",
};
export interface HerdrProviderOptions {
  pollIntervalMs?: number;
  requestTimeoutMs?: number;
  terminals?: Map<string, HerdrTerminal>;
  managed?: ReturnType<typeof createManagedHerdr>;
}

export type HerdrTerminal = ((
  input: z.infer<typeof terminal.input>,
) => Promise<z.infer<typeof terminal.output>>) & {
  attach?: (mode: "control" | "observe", onFrame: (frame: TerminalFrame) => void) => TerminalHandle;
};

export function createHerdrProvider(options: HerdrProviderOptions = {}): ProviderRegistration {
  const timeout = options.requestTimeoutMs ?? 5000;
  const managed = options.managed ?? createManagedHerdr();
  return {
    id: "herdr",
    label: "Herdr",
    requiresConfiguration: true,
    command: ["herdr"],
    installation: managed.installation,
    description:
      "Optional direct CLI execution through an already running Herdr Unix-socket engine",
    async status({ launch }) {
      const socket = new HerdrSocket(
        resolveSocketPath(launch?.env ?? (process.env as Record<string, string>)),
        Math.min(timeout, 3000),
      );
      try {
        await ping(socket);
        return { available: true };
      } catch (error) {
        return { available: false, diagnostic: failure(error).message };
      } finally {
        socket.close();
      }
    },
    async connect(request) {
      if (!request.versions.includes(1))
        throw new HerdrError("protocol", "Herdr provider protocol version 1 is required");
      const env =
        request.launch?.env ??
        Object.fromEntries(
          Object.entries(process.env).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        );
      const socket = new HerdrSocket(resolveSocketPath(env), timeout);
      try {
        await ping(socket);
      } catch (error) {
        socket.close();
        throw error;
      }
      const binary = await managed.resolveBinary({
        launch: {
          command: request.launch?.command ?? "herdr",
          args: request.launch?.args ?? [],
          env,
          resolved: true,
        },
        signal: new AbortController().signal,
      });
      return connection(
        socket,
        env,
        negotiateProviderCapabilities(request.capabilities, capabilities),
        options.pollIntervalMs ?? 350,
        options.terminals ?? new Map(),
        binary ?? request.launch?.command ?? "herdr",
        request.launch?.args ?? [],
      );
    },
  };
}

async function ping(socket: HerdrSocket): Promise<void> {
  if (!pongSchema.safeParse(await socket.request("ping")).success)
    throw new HerdrError("protocol", "Herdr engine must speak Unix-socket protocol 1 (v0.9.5 API)");
}
function failure(error: unknown): ProviderError {
  return {
    code: error instanceof HerdrError ? error.code : "herdr_error",
    message: error instanceof Error ? error.message : "Herdr operation failed",
  };
}
interface Turn {
  id: string;
  baseline: string;
  completion: number;
  working: boolean;
  submitted: boolean;
  stopRequested: boolean;
  delivered: Promise<void>;
}
interface Session {
  config: ProviderSessionConfig;
  paneId: string;
  workspaceId: string;
  kind: string;
  launchMode: "native" | "pane-shell";
  prefix?: string;
  turn?: Turn;
  stop?: () => void;
  timer?: ReturnType<typeof setInterval>;
  polling?: Promise<void>;
  closing: boolean;
  failed: boolean;
  blocked?: { id: string; screen: string; choices: BlockedChoice[] };
  resolvedScreen?: string;
  resolving: boolean;
  sidecar?: HerdrSidecar;
  streams: Set<TerminalHandle>;
  lastOutput?: string;
  nativeSessionId?: string | null;
}

function connection(
  socket: HerdrSocket,
  env: Record<string, string>,
  negotiated: readonly string[],
  interval: number,
  terminals: Map<string, HerdrTerminal>,
  terminalCommand: string,
  terminalArgs: readonly string[],
): ProviderConnection {
  const listeners = new Set<(event: ProviderEvent) => void>();
  const sessions = new Map<string, Session>();
  const opening = new Set<string>();
  const tasks = new Set<Promise<void>>();
  let closed = false;
  const emit = (event: ProviderEvent) => {
    if (!closed) for (const listener of listeners) listener(event);
  };
  function identity(id: string, session: Session, value: unknown) {
    const parsed = nativeIdSchema.safeParse(value);
    const nativeSessionId = parsed.success ? parsed.data : null;
    if (session.nativeSessionId === nativeSessionId) return;
    session.nativeSessionId = nativeSessionId;
    if (negotiated.includes("session.native_identity"))
      emit({ type: "session.native_identity", sessionId: id, nativeSessionId });
  }
  const finishTurn = (
    id: string,
    session: Session,
    state: "completed" | "failed" | "canceled",
    error?: ProviderError,
  ) => {
    const turn = session.turn;
    session.turn = undefined;
    if (turn)
      emit({
        type: "session.turn",
        sessionId: id,
        turnId: turn.id,
        state,
        ...(error ? { error } : {}),
      });
  };
  const runtimeFailure = (id: string, session: Session, error: unknown) => {
    if (session.closing || session.failed || closed) return;
    session.failed = true;
    clearInterval(session.timer);
    session.stop?.();
    for (const stream of session.streams) stream.close();
    session.streams.clear();
    finishTurn(id, session, "failed", failure(error));
    emit({
      type: "session.runtime_failed",
      sessionId: id,
      error: failure(error),
    });
  };
  function shellPane(paneId: string) {
    return [...sessions.values()].some(
      (session) => session.paneId === paneId && session.launchMode === "pane-shell",
    );
  }
  async function sendKeys(session: Session, keys: string[]) {
    await socket.request(
      session.launchMode === "pane-shell" ? "pane.send_keys" : "agent.send_keys",
      {
        ...(session.launchMode === "pane-shell"
          ? { pane_id: session.paneId }
          : { target: session.paneId }),
        keys,
      },
    );
  }
  async function read(paneId: string): Promise<string> {
    const shell = shellPane(paneId);
    return z.object({ read: z.object({ text: z.string() }) }).parse(
      await socket.request(shell ? "pane.read" : "agent.read", {
        ...(shell ? { pane_id: paneId } : { target: paneId }),
        source: "recent_unwrapped",
        format: "text",
        strip_ansi: true,
        lines: 1000,
      }),
    ).read.text;
  }
  async function get(paneId: string, shell = shellPane(paneId)) {
    if (shell) {
      const pane = z
        .object({
          pane: agentSchema.extend({
            agent_status: agentSchema.shape.agent_status.optional(),
            title: z.string().optional(),
          }),
        })
        .parse(await socket.request("pane.get", { pane_id: paneId })).pane;
      return {
        ...pane,
        agent_status: pane.agent_status ?? "unknown",
        name: pane.name ?? pane.title,
      };
    }
    return z
      .object({ agent: agentSchema })
      .parse(await socket.request("agent.get", { target: paneId })).agent;
  }
  async function restore(persistence: ProviderPersistence, kind: string, cwd: string) {
    if (persistence.version !== 1)
      throw new HerdrError("persistence", "Unsupported Herdr persistence version");
    const saved = persistenceSchema.parse(persistence.data);
    const agent = await get(saved.paneId, saved.launchMode === "pane-shell");
    const owned =
      saved.launchMode === "pane-shell"
        ? z
            .object({
              workspaces: z.array(z.object({ workspace_id: z.string(), label: z.string() })),
            })
            .parse(await socket.request("workspace.list"))
            .workspaces.some(
              (workspace) =>
                workspace.workspace_id === saved.workspaceId &&
                workspace.label.startsWith("paseo-"),
            )
        : agent.name?.startsWith("paseo-");
    if (
      agent.pane_id !== saved.paneId ||
      agent.workspace_id !== saved.workspaceId ||
      saved.kind !== kind ||
      (saved.launchMode === "native" && agent.agent !== kind) ||
      agent.cwd !== cwd ||
      !owned ||
      [...sessions.values()].some((session) => session.paneId === saved.paneId)
    )
      throw new HerdrError("stale_session", "Herdr persisted pane or CLI kind no longer matches");
    return saved;
  }
  function resolveBlocked(id: string, session: Session): void {
    if (!session.blocked) return;
    emit({
      type: "session.permission_resolved",
      sessionId: id,
      permissionId: session.blocked.id,
    });
    session.blocked = undefined;
  }
  function surfaceBlocked(id: string, session: Session, screen: string): void {
    const normalized = cleanScreen(screen);
    if (session.resolvedScreen === normalized) return;
    if (session.blocked?.screen === normalized) return;
    resolveBlocked(id, session);
    const choices = blockedChoices(normalized);
    if (choices.length && negotiated.includes("permission")) {
      session.blocked = { id: randomUUID(), screen: normalized, choices };
      emit({
        type: "session.permission",
        sessionId: id,
        request: {
          id: session.blocked.id,
          name: "Herdr native prompt",
          kind: "other",
          title: "Herdr CLI needs a decision",
          description: normalized,
          actions: choices.map((choice) => choice.action),
        },
      });
    } else
      emit({
        type: "session.notice",
        sessionId: id,
        notice: {
          id: "herdr-blocked",
          severity: "warning",
          title: "Herdr CLI is blocked",
          description:
            "Native prompt could not be mapped safely. Resolve it using Herdr terminal controls.",
        },
      });
  }
  async function poll(id: string, session: Session): Promise<void> {
    if (session.polling || session.resolving || session.closing || session.failed || closed) return;
    session.polling = (async () => {
      const turn = session.turn?.submitted ? session.turn : undefined;
      const agent = await get(session.paneId);
      identity(id, session, agent.agent_session?.value);
      const text = await read(session.paneId);
      if (session.closing || closed || session.resolving) return;
      checkShellLaunch(session, text);
      await session.sidecar?.poll(agent.agent_session?.value, turn?.id);
      if (session.closing || closed) return;
      if (agent.agent_status === "blocked" || shellBlocked(session, text))
        surfaceBlocked(id, session, text);
      else {
        resolveBlocked(id, session);
        session.resolvedScreen = undefined;
      }
      if (!turn?.submitted || session.turn !== turn) return;
      updateTurn(id, session, turn, agent, text);
    })()
      .catch((error: unknown) => runtimeFailure(id, session, error))
      .finally(() => {
        session.polling = undefined;
      });
    await session.polling;
  }
  function updateTurn(
    id: string,
    session: Session,
    turn: Turn,
    agent: z.infer<typeof agentSchema>,
    text: string,
  ) {
    if (agent.agent_status === "working") turn.working = true;
    const output = text.startsWith(turn.baseline)
      ? text.slice(turn.baseline.length).trim()
      : text.trim();
    if (output && !session.sidecar?.attached && output !== session.lastOutput) {
      session.lastOutput = output;
      emit({
        type: "timeline.item",
        sessionId: id,
        item: {
          type: "assistant_message",
          id: `herdr-output-${turn.id}`,
          text: output,
        },
      });
    }
    if (
      !turn.stopRequested &&
      (agent.agent_status === "idle" || agent.agent_status === "done") &&
      (turn.working || (agent.completion_seq ?? 0) > turn.completion)
    )
      finishTurn(id, session, "completed");
  }
  async function dispose(id: string, session: Session): Promise<void> {
    session.closing = true;
    terminals.delete(id);
    resolveBlocked(id, session);
    clearInterval(session.timer);
    session.stop?.();
    for (const stream of session.streams) stream.close();
    session.streams.clear();
    if (session.turn) {
      session.turn.stopRequested = true;
      await session.turn.delivered;
      await sendKeys(session, ["ctrl-c"]).catch(() => {});
      finishTurn(id, session, "canceled");
    }
    await session.polling;
    if (!session.config.persist)
      await socket.request("workspace.close", {
        workspace_id: session.workspaceId,
      });
  }
  async function dispatch(input: ProviderInput): Promise<void> {
    if (input.type === "catalog") {
      emit({ type: "catalog", requestId: input.requestId, catalog });
      return;
    }
    if (input.type === "sessions") {
      const result = z
        .object({ agents: z.array(agentSchema) })
        .parse(await socket.request("agent.list"));
      const found = result.agents.filter(
        (agent) =>
          agent.name?.startsWith("paseo-") &&
          HERDR_NATIVE_KINDS.includes(agent.agent as (typeof HERDR_NATIVE_KINDS)[number]) &&
          agent.cwd &&
          (!input.cwd || agent.cwd === input.cwd) &&
          (!input.query || agent.name.includes(input.query)),
      );
      emit({
        type: "sessions",
        requestId: input.requestId,
        sessions: found.slice(0, input.limit ?? 100).map((agent) => ({
          cwd: agent.cwd!,
          title: agent.name,
          persistence: {
            version: 1,
            data: {
              paneId: agent.pane_id,
              workspaceId: agent.workspace_id,
              kind: agent.agent!,
            },
          },
        })),
      });
      return;
    }
    if (input.type === "session.open") return openSession(input);
    return dispatchSession(input);
  }
  async function openSession(
    input: Extract<ProviderInput, { type: "session.open" }>,
  ): Promise<void> {
    if (
      sessions.has(input.sessionId) ||
      opening.has(input.sessionId) ||
      terminals.has(input.sessionId)
    )
      throw new HerdrError("duplicate_session", "Herdr session already open");
    opening.add(input.sessionId);
    let workspaceId: string | undefined;
    let session: Session | undefined;
    try {
      const config = input.config;
      const { kind, args, command } = buildLaunch(config);
      let launchMode: Session["launchMode"] = kind === "traecli" ? "pane-shell" : "native";
      const effectiveEnv = { ...env, ...config.env };
      const sidecar = await HerdrSidecar.create(
        {
          agentId: input.sessionId,
          agentKind: kind,
          cwd: config.cwd,
          homeDir: effectiveEnv.HOME ?? homedir(),
          env: effectiveEnv,
          startedAtMs: Date.now(),
        },
        !input.persistence,
        emit,
        negotiated.includes("session.metrics"),
        negotiated.includes("session.title"),
      );
      let paneId: string;
      if (input.persistence) {
        const saved = await restore(input.persistence, kind, config.cwd);
        paneId = saved.paneId;
        workspaceId = saved.workspaceId;
        launchMode = saved.launchMode;
      } else {
        const created = z
          .object({
            workspace: z.object({ workspace_id: z.string() }),
            root_pane: z.object({ pane_id: z.string() }),
          })
          .parse(
            await socket.request("workspace.create", {
              cwd: config.cwd,
              label: `paseo-${input.sessionId}`,
              focus: false,
              env: { ...env, ...config.env },
            }),
          );
        workspaceId = created.workspace.workspace_id;
        paneId = created.root_pane.pane_id;
        if (closed) throw new HerdrError("closed", "Herdr connection closed during launch");
        launchMode = await startCli(
          input.sessionId,
          paneId,
          workspaceId,
          kind,
          command,
          args,
          launchMode,
        );
      }
      if (closed) throw new HerdrError("closed", "Herdr connection closed during launch");
      session = {
        config,
        paneId,
        workspaceId,
        kind,
        launchMode,
        closing: false,
        failed: false,
        resolving: false,
        sidecar,
        streams: new Set(),
        prefix: input.persistence ? undefined : config.systemPrompt,
      };
      sessions.set(input.sessionId, session);
      const current = session;
      terminals.set(input.sessionId, terminalEndpoint(input.sessionId, current, effectiveEnv));
      session.stop = await socket.subscribe(
        paneId,
        (event) => {
          const data = event.data as Record<string, unknown> | undefined;
          if (
            data?.pane_id !== paneId &&
            (data?.pane as Record<string, unknown> | undefined)?.pane_id !== paneId &&
            event.event !== "events_lost"
          )
            return;
          if (event.event === "pane.exited" || event.event === "pane.closed")
            runtimeFailure(
              input.sessionId,
              current,
              new HerdrError("native_exit", "Herdr CLI pane exited or closed"),
            );
          else void poll(input.sessionId, current);
        },
        (error) => runtimeFailure(input.sessionId, current, error),
      );
      await initializeSession(input, session);
    } catch (error) {
      session?.stop?.();
      clearInterval(session?.timer);
      for (const stream of session?.streams ?? []) stream.close();
      sessions.delete(input.sessionId);
      terminals.delete(input.sessionId);
      if (workspaceId && !input.persistence)
        await socket.request("workspace.close", { workspace_id: workspaceId }).catch(() => {});
      throw error;
    } finally {
      opening.delete(input.sessionId);
    }
    return;
  }
  async function startCli(
    id: string,
    paneId: string,
    workspaceId: string,
    kind: string,
    command: string,
    args: string[],
    mode: Session["launchMode"],
  ): Promise<Session["launchMode"]> {
    if (mode === "native") {
      try {
        const started = z
          .object({ agent: agentSchema })
          .parse(
            await socket.request(
              "agent.start",
              { name: `paseo-${id}`, kind, pane_id: paneId, args, timeout_ms: 45000 },
              55000,
            ),
          );
        if (started.agent.pane_id !== paneId || started.agent.workspace_id !== workspaceId)
          throw new HerdrError("protocol", "Herdr launched a different pane than requested");
      } catch (error) {
        if (
          error instanceof HerdrError &&
          error.code === "agent_not_ready" &&
          /blocked/i.test(error.message)
        ) {
          const agent = await get(paneId, false);
          if (
            agent.pane_id !== paneId ||
            agent.workspace_id !== workspaceId ||
            agent.agent_status !== "blocked"
          )
            throw error;
        } else {
          if (!unsupportedKind(error)) throw error;
          mode = "pane-shell";
        }
      }
    }
    if (mode === "pane-shell")
      await socket.request("pane.send_input", {
        pane_id: paneId,
        text: shellCommand(command, args),
        keys: ["enter"],
      });
    return mode;
  }
  async function initializeSession(
    input: Extract<ProviderInput, { type: "session.open" }>,
    session: Session,
  ): Promise<void> {
    const { config, paneId, workspaceId, kind, sidecar } = session;
    emit({
      type: "session.opened",
      requestId: input.requestId,
      sessionId: input.sessionId,
      cwd: config.cwd,
      title: config.title,
      restoration: "core",
      capabilities: negotiated,
      ...(config.persist
        ? {
            persistence: {
              version: 1,
              data: { paneId, workspaceId, kind, launchMode: session.launchMode },
            },
          }
        : {}),
    });
    if (session.launchMode === "pane-shell")
      emit({
        type: "session.notice",
        sessionId: input.sessionId,
        notice: {
          id: "herdr-pane-shell",
          severity: "warning",
          title: "Herdr pane-shell fallback",
          description:
            "Native CLI permissions remain enabled. Completion requires reported pane status; unclassified turns remain active until interrupted. Restore checks workspace ownership and cwd.",
        },
      });
    emit({
      type: "session.config",
      sessionId: input.sessionId,
      config: {
        model: config.model,
        mode: kind,
        thinkingOption: config.thinkingOption,
        models: [],
        modes: catalog.modes,
        thinkingOptions: [],
      },
    });
    emit({
      type: "session.notice",
      sessionId: input.sessionId,
      notice: {
        id: "herdr-pty",
        severity: "info",
        title: "Herdr PTY transport",
        description:
          "Local transcript sidecars enrich reasoning, tools and usage when available; otherwise output is bounded terminal snapshots. Engines must already be installed.",
      },
    });
    const agent = await get(paneId);
    checkShellLaunch(session, await read(paneId));
    identity(input.sessionId, session, agent.agent_session?.value);
    await sidecar?.initialize(
      agent.agent_session?.value,
      !!input.persistence && input.history === "replay",
    );
    if (input.persistence && input.history === "replay" && !sidecar?.attached)
      emit({
        type: "timeline.item",
        sessionId: input.sessionId,
        item: {
          type: "notification",
          id: `herdr-history-${paneId}`,
          level: "info",
          message: `Restored Herdr terminal history (bounded scrollback):\n${await read(paneId)}`,
        },
      });
    session.timer = setInterval(() => {
      void poll(input.sessionId, session);
    }, interval);
    emit({
      type: "session.ready",
      requestId: input.requestId,
      sessionId: input.sessionId,
    });
    void poll(input.sessionId, session);
  }
  function terminalEndpoint(
    id: string,
    current: Session,
    effectiveEnv: Record<string, string>,
  ): HerdrTerminal {
    const paneId = current.paneId;
    const endpoint: HerdrTerminal = async (request) => {
      if (closed || current.closing || current.failed)
        throw new HerdrError("unavailable_session", "Herdr session is not available");
      if (request.operation === "read") return { text: await read(paneId) };
      if (
        request.operation === "input" ||
        request.operation === "resize" ||
        request.operation === "detach"
      )
        throw new HerdrError("attachment", "Use a live terminal stream attachment");
      if (current.resolving)
        throw new HerdrError("busy", "Herdr permission decision is in progress");
      await socket.request(request.operation === "text" ? "pane.send_text" : "pane.send_keys", {
        pane_id: paneId,
        ...(request.operation === "text" ? { text: request.text } : { keys: request.keys }),
      });
      resolveBlocked(id, current);
      void poll(id, current);
      return {};
    };
    endpoint.attach = (mode, onFrame) => {
      if (closed || current.closing || current.failed)
        throw new HerdrError("unavailable_session", "Herdr session is not available");
      if (current.streams.size >= 8)
        throw new HerdrError("attachment_limit", "Too many terminal attachments");
      let ended = false;
      const bridge = attachHerdrTerminal({
        paneId,
        command: terminalCommand,
        args: terminalArgs,
        env: effectiveEnv,
        socketPath: resolveSocketPath(env),
        sessionName: env.HERDR_SESSION,
        mode,
        client: socket,
        onFrame: (frame) => {
          onFrame(frame);
          if (frame.type === "exit") {
            ended = true;
            current.streams.delete(handle);
          }
        },
      });
      const handle: TerminalHandle = {
        write: (data) => bridge.write(data),
        resize: (cols, rows) => bridge.resize(cols, rows),
        close: () => {
          if (ended) return;
          ended = true;
          bridge.close();
          current.streams.delete(handle);
          onFrame({ type: "exit", exitCode: 0 });
        },
      };
      current.streams.add(handle);
      return handle;
    };
    return endpoint;
  }
  async function dispatchSession(input: ProviderInput): Promise<void> {
    if (!("sessionId" in input))
      throw new HerdrError("unsupported", `Herdr does not support ${input.type}`);
    const session = sessions.get(input.sessionId);
    if (!session || session.closing || session.failed)
      throw new HerdrError("unavailable_session", "Herdr session is not available");
    if (input.type === "session.prompt") return promptSession(input, session);
    return dispatchSessionControl(input, session);
  }
  async function promptSession(
    input: Extract<ProviderInput, { type: "session.prompt" }>,
    session: Session,
  ): Promise<void> {
    if (session.turn) throw new HerdrError("busy", "Herdr already has an active turn");
    if (
      input.prompt.input.type !== "message" ||
      input.prompt.input.content.some((part) => part.type !== "text")
    )
      throw new HerdrError("unsupported", "Herdr accepts text messages only");
    let delivered!: () => void;
    const turn: Turn = {
      id: randomUUID(),
      baseline: "",
      completion: 0,
      working: false,
      submitted: false,
      stopRequested: false,
      delivered: new Promise<void>((resolve) => {
        delivered = resolve;
      }),
    };
    session.turn = turn;
    try {
      const agent = await get(session.paneId);
      if (nativeBusy(session, agent))
        throw new HerdrError(
          "native_busy",
          "Herdr CLI is busy or blocked; resolve its terminal prompt first",
        );
      turn.baseline = await read(session.paneId);
      checkShellLaunch(session, turn.baseline);
      if (shellBlocked(session, turn.baseline))
        throw new HerdrError("native_busy", "Herdr CLI is awaiting a native decision");
      session.lastOutput = undefined;
      await session.sidecar?.poll(agent.agent_session?.value);
      turn.completion = agent.completion_seq ?? 0;
      const text = input.prompt.input.content
        .map((part) => (part.type === "text" ? part.text : ""))
        .join("\n");
      if (!text.trim()) throw new HerdrError("empty_prompt", "Herdr prompt is empty");
      if (session.turn !== turn || turn.stopRequested || session.closing || closed)
        throw new HerdrError("canceled", "Herdr prompt canceled before submission");
      const response = await submitPrompt(session, text);
      turn.submitted = true;
      if (session.turn !== turn || session.closing || closed) return;
      session.prefix = undefined;
      turn.working = response.agent.agent_status === "working";
      emit({
        type: "timeline.item",
        sessionId: input.sessionId,
        item: {
          type: "user_message",
          id: `herdr-user-${turn.id}`,
          clientMessageId: input.prompt.clientMessageId,
          text,
        },
      });
      emit({
        type: "session.prompt_result",
        sessionId: input.sessionId,
        clientMessageId: input.prompt.clientMessageId,
        result: { type: "turn", turnId: turn.id },
      });
      emit({
        type: "session.turn",
        sessionId: input.sessionId,
        turnId: turn.id,
        state: "started",
      });
      void poll(input.sessionId, session);
    } catch (error) {
      if (session.turn === turn) session.turn = undefined;
      throw error;
    } finally {
      delivered();
    }
    return;
  }
  async function submitPrompt(session: Session, text: string) {
    const promptText = session.prefix ? `${session.prefix}\n\n${text}` : text;
    if (session.launchMode === "pane-shell") {
      await socket.request("pane.send_input", {
        pane_id: session.paneId,
        text: promptText,
        keys: ["enter"],
      });
      return { agent: await get(session.paneId) };
    }
    return z
      .object({ agent: agentSchema })
      .parse(await socket.request("agent.prompt", { target: session.paneId, text: promptText }));
  }
  function checkShellLaunch(session: Session, text: string): void {
    if (
      session.launchMode === "pane-shell" &&
      /^(?:.*(?:sh|bash|zsh):.*(?:command not found|not found|no such file|permission denied)|.*: command not found)\s*$/im.test(
        cleanScreen(text).slice(-2000),
      )
    )
      throw new HerdrError(
        "native_launch",
        "Herdr pane-shell CLI could not launch; inspect the native terminal",
      );
  }
  function shellBlocked(session: Session, text: string): boolean {
    return (
      session.launchMode === "pane-shell" &&
      /(?:allow|approve|permission|trust|confirm|proceed|continue).*[?\n]/i.test(
        text.slice(-2000),
      ) &&
      blockedChoices(text).length > 0
    );
  }
  function nativeBusy(session: Session, agent: z.infer<typeof agentSchema>): boolean {
    return (
      agent.agent_status === "working" || agent.agent_status === "blocked" || !!session.blocked
    );
  }
  async function dispatchSessionControl(
    input: ProviderInput & { sessionId: string },
    session: Session,
  ): Promise<void> {
    if (input.type === "session.permission") {
      if (session.resolving)
        throw new HerdrError("busy", "Herdr permission decision is in progress");
      session.resolving = true;
      try {
        await session.polling;
        const blocked = session.blocked;
        if (!blocked || blocked.id !== input.permissionId)
          throw new HerdrError("stale_permission", "Herdr prompt is no longer pending");
        const choice = blocked.choices.find(
          (item) =>
            item.action.id === input.response.selectedActionId &&
            item.action.behavior === input.response.behavior,
        );
        if (!choice)
          throw new HerdrError(
            "invalid_permission",
            "Select an explicit matching native prompt action",
          );
        const agent = await get(session.paneId);
        if (
          session.closing ||
          closed ||
          (session.launchMode === "native" && agent.agent_status !== "blocked") ||
          cleanScreen(await read(session.paneId)) !== blocked.screen
        )
          throw new HerdrError(
            "stale_permission",
            "Herdr native prompt changed; review the current prompt",
          );
        for (const key of choice.navigation) {
          if (session.closing || closed)
            throw new HerdrError("closed", "Herdr session closed during permission response");
          await sendKeys(session, [key]);
          await new Promise<void>((resolve) => setTimeout(resolve, 60));
        }
        if (session.closing || closed)
          throw new HerdrError("closed", "Herdr session closed during permission response");
        await sendKeys(session, choice.commit);
        session.resolvedScreen = blocked.screen;
        resolveBlocked(input.sessionId, session);
      } finally {
        session.resolving = false;
      }
      return;
    }
    if (input.type === "session.interrupt") {
      const turn = session.turn;
      if (turn) {
        turn.stopRequested = true;
        await turn.delivered;
      }
      await sendKeys(session, ["ctrl-c"]);
      finishTurn(input.sessionId, session, "canceled");
      emit({ type: "request.completed", requestId: input.requestId });
      return;
    }
    if (input.type === "session.close") {
      await dispose(input.sessionId, session);
      sessions.delete(input.sessionId);
      emit({ type: "session.closed", sessionId: input.sessionId });
      emit({ type: "request.completed", requestId: input.requestId });
      return;
    }
    throw new HerdrError("unsupported", `Herdr does not support ${input.type}`);
  }
  return {
    version: 1,
    capabilities: negotiated,
    async send(input) {
      if (closed) throw new HerdrError("closed", "Herdr connection is closed");
      requireProviderCapabilities(negotiated, input);
      const task = Promise.resolve()
        .then(() => (closed ? undefined : dispatch(input)))
        .catch((error: unknown) => {
          if (input.type === "session.prompt")
            emit({
              type: "session.prompt_result",
              sessionId: input.sessionId,
              clientMessageId: input.prompt.clientMessageId,
              result: { type: "failed", error: failure(error) },
            });
          else if (input.type === "session.permission")
            emit({
              type: "session.notice",
              sessionId: input.sessionId,
              notice: {
                id: `herdr-permission-${input.permissionId}`,
                severity: "error",
                title: "Herdr permission response failed",
                description: failure(error).message,
              },
            });
          else if ("requestId" in input)
            emit({
              type: "request.failed",
              requestId: input.requestId,
              error: failure(error),
            });
        })
        .finally(() => tasks.delete(task));
      tasks.add(task);
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async close() {
      if (closed) return;
      closed = true;
      await Promise.allSettled([...sessions].map(([id, session]) => dispose(id, session)));
      socket.close();
      await Promise.allSettled(tasks);
      sessions.clear();
      listeners.clear();
    },
  };
}
