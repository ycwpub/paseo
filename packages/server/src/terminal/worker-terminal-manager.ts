import { fileURLToPath } from "node:url";
import { fork } from "node:child_process";
import type { Readable } from "node:stream";
import type { EventEmitter } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import { assertAbsolutePath, isSameOrDescendantPath } from "../server/path-utils.js";
import type { TerminalState } from "@getpaseo/protocol/messages";
import type { TerminalActivity, TerminalActivityState } from "@getpaseo/protocol/terminal-activity";
import { deriveTerminalActivityStatusBucket } from "@getpaseo/protocol/terminal-activity";
import type {
  ClientMessage,
  ServerMessage,
  TerminalActivityTransition,
  TerminalCommandFinishedInfo,
  TerminalExitInfo,
  TerminalSession,
  TerminalStateSnapshot,
} from "./terminal.js";
import type { CaptureTerminalLinesResult } from "./terminal-capture.js";
import type {
  TerminalActivityListener,
  TerminalActivityTransitionEvent,
  TerminalListItem,
  TerminalManager,
  ShutdownTerminalManager,
  TerminalWorkspaceContributionChangedEvent,
  TerminalWorkspaceContributionChangedListener,
  TerminalsChangedEvent,
  TerminalsChangedListener,
} from "./terminal-manager.js";
import type {
  TerminalWorkerRequest,
  TerminalWorkerResponse,
  TerminalWorkerToParentMessage,
  WorkerCreateTerminalOptions,
  TerminalWorkerStateResult,
  WorkerTerminalInfo,
} from "./terminal-worker-protocol.js";

const REQUEST_TIMEOUT_MS = 10000;

type RequiredWorkerTerminalInfo = WorkerTerminalInfo & { workspaceId: string };

function requiredWorkspaceId(workspaceId: string | undefined): string {
  if (workspaceId === undefined) {
    throw new Error("workspaceId is required");
  }
  return workspaceId;
}

function asRequiredWorkerTerminalInfo(info: WorkerTerminalInfo): RequiredWorkerTerminalInfo {
  requiredWorkspaceId(info.workspaceId);
  return info as RequiredWorkerTerminalInfo;
}

type TerminalWorkerRequestInput = TerminalWorkerRequest extends infer Request
  ? Request extends TerminalWorkerRequest
    ? Omit<Request, "requestId">
    : never
  : never;

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
  type: TerminalWorkerRequest["type"];
}

interface WorkerTerminalRecord {
  info: RequiredWorkerTerminalInfo;
  state: TerminalState;
  activity: TerminalActivity | null;
  // Cached input-mode preamble from the worker (the authoritative tracker lives
  // in the worker process). Refreshed on every getTerminalState response and on
  // the snapshotReady event that precedes a live-restore replay.
  replayPreamble: string;
  exitInfo: TerminalExitInfo | null;
  messageListeners: Set<(msg: ServerMessage) => void>;
  exitListeners: Set<(info: TerminalExitInfo) => void>;
  commandFinishedListeners: Set<(info: TerminalCommandFinishedInfo) => void>;
  titleChangeListeners: Set<(title?: string) => void>;
  activityChangeListeners: Set<(transition: TerminalActivityTransition) => void>;
  session: TerminalSession;
}

interface TerminalWorkerProcess {
  connected: boolean;
  killed: boolean;
  send(message: TerminalWorkerRequest, callback: (error: Error | null) => void): boolean;
  disconnect(): void;
  kill(signal?: NodeJS.Signals): boolean;
  stdout?: Readable | null;
  stderr?: Readable | null;
  on(event: "message", listener: (message: TerminalWorkerToParentMessage) => void): this;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  on(event: "close", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  on(event: "error", listener: (error: Error) => void): this;
  on(event: "disconnect", listener: () => void): this;
  off: EventEmitter["off"];
}

interface WorkerTerminalManagerOptions {
  requestTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  forkWorker?: () => TerminalWorkerProcess;
  getTerminalActivityUrl?: () => string | null;
}

function createActivityToken(): string {
  return randomBytes(32).toString("base64url");
}

function resolveWorkerUrl(): URL {
  const currentUrl = import.meta.url;
  if (currentUrl.endsWith(".ts")) {
    return new URL("./terminal-worker-process.ts", currentUrl);
  }
  return new URL("./terminal-worker-process.js", currentUrl);
}

function resolveWorkerExecArgv(): string[] {
  if (!import.meta.url.endsWith(".ts")) {
    return [];
  }
  const loaderUrl = new URL("./terminal-ts-loader.mjs", import.meta.url).href;
  const importSource = [
    'import { register } from "node:module";',
    'import { pathToFileURL } from "node:url";',
    `register(${JSON.stringify(loaderUrl)}, pathToFileURL("./"));`,
  ].join(" ");
  return [
    "--experimental-strip-types",
    "--import",
    `data:text/javascript,${encodeURIComponent(importSource)}`,
  ];
}

function isResponse(message: TerminalWorkerToParentMessage): message is TerminalWorkerResponse {
  return message.type === "response";
}

function cloneTerminalInfo(info: RequiredWorkerTerminalInfo): RequiredWorkerTerminalInfo {
  return {
    id: info.id,
    name: info.name,
    cwd: info.cwd,
    workspaceId: info.workspaceId,
    ...(info.title ? { title: info.title } : {}),
    activity: info.activity,
  };
}

function forkTerminalWorker(): TerminalWorkerProcess {
  return fork(fileURLToPath(resolveWorkerUrl()), [], {
    execArgv: resolveWorkerExecArgv(),
    serialization: "advanced",
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  }) as TerminalWorkerProcess;
}

export function createWorkerTerminalManager(
  managerOptions: WorkerTerminalManagerOptions = {},
): ShutdownTerminalManager {
  const worker = managerOptions.forkWorker ? managerOptions.forkWorker() : forkTerminalWorker();
  const requestTimeoutMs = managerOptions.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const pendingRequests = new Map<string, PendingRequest>();
  const recordsById = new Map<string, WorkerTerminalRecord>();
  const terminalIdsByCwd = new Map<string, Set<string>>();
  const terminalActivityTokenById = new Map<string, string>();
  const terminalsChangedListeners = new Set<TerminalsChangedListener>();
  const terminalActivityListeners = new Set<TerminalActivityListener>();
  const terminalWorkspaceContributionChangedListeners =
    new Set<TerminalWorkspaceContributionChangedListener>();
  let workerExited = false;
  let workerShutdownTimer: ReturnType<typeof setTimeout> | null = null;
  let stopping = false;
  let shutdownPromise: Promise<void> | null = null;
  let shutdownFinished = false;
  let shutdownAcknowledged = false;
  let workerClosed = false;
  let workerFailure: Error | null = null;
  let shutdownSignal: NodeJS.Signals | null = null;
  const closeWaiters = new Set<() => void>();
  const streams = [worker.stdout, worker.stderr].filter((stream): stream is Readable => !!stream);

  function notifyCloseWaiters(): void {
    for (const waiter of closeWaiters) waiter();
  }
  for (const stream of streams) {
    stream.on("end", notifyCloseWaiters);
    stream.on("close", notifyCloseWaiters);
    stream.on("error", onWorkerError);
    stream.resume();
  }

  function emitTerminalsChanged(event: TerminalsChangedEvent): void {
    for (const listener of Array.from(terminalsChangedListeners)) {
      try {
        listener(event);
      } catch {
        // no-op
      }
    }
  }

  function emitTerminalWorkspaceContributionChanged(
    event: TerminalWorkspaceContributionChangedEvent,
  ): void {
    for (const listener of Array.from(terminalWorkspaceContributionChangedListeners)) {
      try {
        listener(event);
      } catch {
        // no-op
      }
    }
  }

  function emitTerminalActivityTransition(event: TerminalActivityTransitionEvent): void {
    for (const listener of Array.from(terminalActivityListeners)) {
      try {
        listener(event);
      } catch {
        // no-op
      }
    }
  }

  function listTerminalItemsForCwd(cwd: string): TerminalListItem[] {
    const terminalIds = terminalIdsByCwd.get(cwd);
    if (!terminalIds) {
      return [];
    }
    const terminals: TerminalListItem[] = [];
    for (const terminalId of terminalIds) {
      const record = recordsById.get(terminalId);
      if (!record) {
        continue;
      }
      terminals.push({
        id: record.info.id,
        name: record.info.name,
        cwd: record.info.cwd,
        workspaceId: record.info.workspaceId,
        ...(record.info.title ? { title: record.info.title } : {}),
        activity: record.activity,
      });
    }
    return terminals;
  }

  function registerRecord(input: {
    info: RequiredWorkerTerminalInfo;
    state: TerminalState;
  }): TerminalSession {
    const existing = recordsById.get(input.info.id);
    if (existing) {
      existing.info = cloneTerminalInfo(input.info);
      existing.state = input.state;
      return existing.session;
    }

    const record: WorkerTerminalRecord = {
      info: cloneTerminalInfo(input.info),
      state: input.state,
      activity: input.info.activity,
      replayPreamble: "",
      exitInfo: null,
      messageListeners: new Set(),
      exitListeners: new Set(),
      commandFinishedListeners: new Set(),
      titleChangeListeners: new Set(),
      activityChangeListeners: new Set(),
      session: undefined as unknown as TerminalSession,
    };

    const session: TerminalSession = {
      get id() {
        return record.info.id;
      },
      get name() {
        return record.info.name;
      },
      get cwd() {
        return record.info.cwd;
      },
      get workspaceId() {
        return record.info.workspaceId;
      },
      send(message: ClientMessage): void {
        if (message.type === "resize") {
          record.state = {
            ...record.state,
            rows: message.rows,
            cols: message.cols,
          };
        }
        sendBestEffortRequest({ type: "send", terminalId: record.info.id, message });
      },
      subscribe(
        listener: (msg: ServerMessage) => void,
        options?: { initialSnapshot?: "state" | "ready" },
      ): () => void {
        record.messageListeners.add(listener);
        if (options?.initialSnapshot === "ready") {
          queueMicrotask(() => {
            if (record.messageListeners.has(listener)) {
              listener({ type: "snapshotReady", revision: 0 });
            }
          });
        }
        return () => {
          record.messageListeners.delete(listener);
        };
      },
      onExit(listener: (info: TerminalExitInfo) => void): () => void {
        if (record.exitInfo) {
          queueMicrotask(() => listener(record.exitInfo!));
          return () => {};
        }
        record.exitListeners.add(listener);
        return () => {
          record.exitListeners.delete(listener);
        };
      },
      onCommandFinished(listener: (info: TerminalCommandFinishedInfo) => void): () => void {
        record.commandFinishedListeners.add(listener);
        return () => {
          record.commandFinishedListeners.delete(listener);
        };
      },
      onTitleChange(listener: (title?: string) => void): () => void {
        record.titleChangeListeners.add(listener);
        if (record.info.title !== undefined) {
          queueMicrotask(() => {
            if (record.titleChangeListeners.has(listener)) {
              listener(record.info.title);
            }
          });
        }
        return () => {
          record.titleChangeListeners.delete(listener);
        };
      },
      onActivityChange(listener: (transition: TerminalActivityTransition) => void): () => void {
        record.activityChangeListeners.add(listener);
        return () => {
          record.activityChangeListeners.delete(listener);
        };
      },
      getActivity(): TerminalActivity | null {
        return record.activity;
      },
      setActivity(state: TerminalActivityState): void {
        record.activity = { state, changedAt: Date.now() };
        sendBestEffortRequest({ type: "setActivity", terminalId: record.info.id, state });
      },
      clearActivityAttention(): boolean {
        if (record.activity?.attentionReason == null) {
          return false;
        }
        record.activity = { state: record.activity.state, changedAt: Date.now() };
        sendBestEffortRequest({ type: "clearAttention", terminalId: record.info.id });
        return true;
      },
      getSize(): { rows: number; cols: number } {
        return {
          rows: record.state.rows,
          cols: record.state.cols,
        };
      },
      getState(): TerminalState {
        return record.state;
      },
      getStateSnapshot(options?: { scrollbackLines?: number }): TerminalStateSnapshot {
        const scrollbackLines = options?.scrollbackLines;
        const scrollback =
          typeof scrollbackLines === "number"
            ? record.state.scrollback.slice(-scrollbackLines)
            : record.state.scrollback;
        return {
          state: { ...record.state, scrollback },
          revision: 0,
        };
      },
      getReplayPreamble(): string {
        // Refreshed from every getTerminalState response, which the controller fetches
        // before every snapshot replay (legacy + visible-snapshot restore). The one
        // gap is restore.mode === "live", which replays without fetching state — there
        // this can be stale/empty. No client sends "live" today; revisit (ship the
        // preamble on the worker's snapshotReady) if one ever does.
        return record.replayPreamble;
      },
      getTitle(): string | undefined {
        return record.info.title;
      },
      setTitle(nextTitle: string): void {
        const manualTitle = nextTitle.trim();
        if (!manualTitle) {
          return;
        }
        record.info = { ...record.info, title: manualTitle };
        for (const listener of Array.from(record.titleChangeListeners)) {
          listener(manualTitle);
        }
      },
      getExitInfo(): TerminalExitInfo | null {
        return record.exitInfo;
      },
      kill(): void {
        sendBestEffortRequest({ type: "killTerminal", terminalId: record.info.id });
      },
      killAndWait(options?: {
        gracefulTimeoutMs?: number;
        forceTimeoutMs?: number;
      }): Promise<void> {
        return sendRequest({
          type: "killTerminalAndWait",
          terminalId: record.info.id,
          ...(options ? { options } : {}),
        }).then(() => undefined);
      },
    };

    record.session = session;
    recordsById.set(record.info.id, record);
    const terminalIds = terminalIdsByCwd.get(record.info.cwd) ?? new Set<string>();
    terminalIds.add(record.info.id);
    terminalIdsByCwd.set(record.info.cwd, terminalIds);
    return session;
  }

  function removeRecord(terminalId: string): WorkerTerminalRecord | undefined {
    const record = recordsById.get(terminalId);
    if (!record) {
      return undefined;
    }
    recordsById.delete(terminalId);
    terminalActivityTokenById.delete(terminalId);
    const terminalIds = terminalIdsByCwd.get(record.info.cwd);
    if (terminalIds) {
      terminalIds.delete(terminalId);
      if (terminalIds.size === 0) {
        terminalIdsByCwd.delete(record.info.cwd);
      }
    }
    return record;
  }

  function handleTerminalMessageEvent(
    message: Extract<TerminalWorkerToParentMessage, { type: "terminalMessage" }>,
  ): void {
    const record = recordsById.get(message.terminalId);
    if (!record) {
      return;
    }
    if (message.message.type === "snapshot") {
      record.state = message.message.state;
    }
    if (message.message.type === "snapshotReady" && message.message.replayPreamble !== undefined) {
      record.replayPreamble = message.message.replayPreamble;
    }
    for (const listener of Array.from(record.messageListeners)) {
      listener(message.message);
    }
  }

  function handleTerminalExitEvent(
    message: Extract<TerminalWorkerToParentMessage, { type: "terminalExit" }>,
  ): void {
    const record = recordsById.get(message.terminalId);
    if (!record) {
      return;
    }
    record.exitInfo = message.info;
    for (const listener of Array.from(record.exitListeners)) {
      listener(message.info);
    }
    record.exitListeners.clear();
    const previousBucket = deriveTerminalActivityStatusBucket(record.activity);
    const removedRecord = removeRecord(message.terminalId);
    if (previousBucket !== null && removedRecord) {
      emitTerminalWorkspaceContributionChanged({
        terminalId: removedRecord.info.id,
        cwd: removedRecord.info.cwd,
        workspaceId: removedRecord.info.workspaceId,
      });
    }
    emitTerminalsChanged({
      cwd: record.info.cwd,
      terminals: listTerminalItemsForCwd(record.info.cwd),
    });
  }

  function handleTerminalTitleChangeEvent(
    message: Extract<TerminalWorkerToParentMessage, { type: "terminalTitleChange" }>,
  ): void {
    const record = recordsById.get(message.terminalId);
    if (!record) {
      return;
    }
    const nextState = { ...record.state };
    if (message.title) {
      nextState.title = message.title;
    } else {
      delete nextState.title;
    }
    record.info = {
      ...record.info,
      ...(message.title ? { title: message.title } : { title: undefined }),
    };
    record.state = nextState;
    for (const listener of Array.from(record.titleChangeListeners)) {
      listener(message.title);
    }
    emitTerminalsChanged({
      cwd: record.info.cwd,
      terminals: listTerminalItemsForCwd(record.info.cwd),
    });
  }

  function handleTerminalCommandFinishedEvent(
    message: Extract<TerminalWorkerToParentMessage, { type: "terminalCommandFinished" }>,
  ): void {
    const record = recordsById.get(message.terminalId);
    if (!record) {
      return;
    }
    for (const listener of Array.from(record.commandFinishedListeners)) {
      listener(message.info);
    }
  }

  function handleTerminalActivityChangeEvent(
    message: Extract<TerminalWorkerToParentMessage, { type: "terminalActivityChange" }>,
  ): void {
    const record = recordsById.get(message.terminalId);
    if (!record) {
      return;
    }
    const previousActivity = record.activity;
    record.activity = message.activity;
    const transition: TerminalActivityTransition = {
      activity: message.activity,
      previous: message.previous,
    };
    for (const listener of Array.from(record.activityChangeListeners)) {
      listener(transition);
    }
    emitTerminalActivityTransition({
      terminalId: record.info.id,
      name: record.info.name,
      cwd: record.info.cwd,
      workspaceId: record.info.workspaceId,
      activity: message.activity,
      previous: message.previous,
    });
    const previousBucket = deriveTerminalActivityStatusBucket(previousActivity);
    const nextBucket = deriveTerminalActivityStatusBucket(message.activity);
    if (previousBucket !== nextBucket) {
      emitTerminalWorkspaceContributionChanged({
        terminalId: record.info.id,
        cwd: record.info.cwd,
        workspaceId: record.info.workspaceId,
      });
    }
    emitTerminalsChanged({
      cwd: record.info.cwd,
      terminals: listTerminalItemsForCwd(record.info.cwd),
    });
  }

  function handleWorkerEvent(message: TerminalWorkerToParentMessage): void {
    switch (message.type) {
      case "terminalCreated": {
        if (stopping) return;
        registerRecord({
          info: asRequiredWorkerTerminalInfo(message.terminal),
          state: message.state,
        });
        emitTerminalsChanged({
          cwd: message.terminal.cwd,
          terminals: listTerminalItemsForCwd(message.terminal.cwd),
        });
        return;
      }

      case "terminalMessage": {
        handleTerminalMessageEvent(message);
        return;
      }

      case "terminalExit": {
        handleTerminalExitEvent(message);
        return;
      }

      case "terminalTitleChange": {
        handleTerminalTitleChangeEvent(message);
        return;
      }

      case "terminalCommandFinished": {
        handleTerminalCommandFinishedEvent(message);
        return;
      }

      case "terminalActivityChange": {
        handleTerminalActivityChangeEvent(message);
        return;
      }
    }
  }

  function rejectPendingRequests(error: Error): void {
    for (const [requestId, pending] of pendingRequests) {
      clearTimeout(pending.timeout);
      pending.reject(error);
      pendingRequests.delete(requestId);
    }
  }

  function onWorkerMessage(message: TerminalWorkerToParentMessage): void {
    if (isResponse(message)) {
      const pending = pendingRequests.get(message.requestId);
      if (!pending) {
        return;
      }
      clearTimeout(pending.timeout);
      pendingRequests.delete(message.requestId);
      if (message.ok) {
        if (pending.type === "shutdown") shutdownAcknowledged = true;
        pending.resolve(message.result);
      } else {
        pending.reject(new Error(message.error));
      }
      return;
    }
    handleWorkerEvent(message);
  }

  function onWorkerExit(code: number | null, signal: NodeJS.Signals | null): void {
    workerExited = true;
    if (workerShutdownTimer) {
      clearTimeout(workerShutdownTimer);
      workerShutdownTimer = null;
    }
    rejectPendingRequests(new Error(`Terminal worker exited (${signal ?? code ?? "unknown"})`));
    if (!shutdownAcknowledged || (signal ? signal !== shutdownSignal : code !== 0)) {
      workerFailure ??= new Error(
        `Terminal worker exited without clean shutdown (${signal ?? code})`,
      );
    }
    notifyCloseWaiters();
  }

  function onWorkerClose(): void {
    workerClosed = true;
    notifyCloseWaiters();
    if (shutdownFinished) removeWorkerListeners();
  }
  function onWorkerError(error: Error): void {
    workerFailure ??= error;
    rejectPendingRequests(error);
    notifyCloseWaiters();
  }
  function onWorkerDisconnect(): void {
    rejectPendingRequests(new Error("Terminal worker disconnected"));
    if (!shutdownAcknowledged) {
      workerFailure ??= new Error("Terminal worker disconnected before shutdown acknowledgement");
    }
    notifyCloseWaiters();
  }
  worker.on("message", onWorkerMessage);
  worker.on("exit", onWorkerExit);
  worker.on("close", onWorkerClose);
  worker.on("error", onWorkerError);
  worker.on("disconnect", onWorkerDisconnect);

  function sendRequest(input: TerminalWorkerRequestInput): Promise<unknown> {
    if (stopping && input.type !== "shutdown") {
      return Promise.reject(new Error("Terminal worker is shutting down"));
    }
    if (workerExited || workerFailure || !worker.connected) {
      return Promise.reject(new Error("Terminal worker is not running"));
    }
    const requestId = randomUUID();
    const message = { ...input, requestId } as TerminalWorkerRequest;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => {
          pendingRequests.delete(requestId);
          reject(new Error(`Terminal worker request timed out: ${input.type}`));
        },
        input.type === "shutdown"
          ? (managerOptions.shutdownTimeoutMs ?? requestTimeoutMs)
          : requestTimeoutMs,
      );
      pendingRequests.set(requestId, { resolve, reject, timeout, type: input.type });
      const onSend = (error: Error | null) => {
        if (!error) {
          return;
        }
        clearTimeout(timeout);
        pendingRequests.delete(requestId);
        reject(error);
      };
      try {
        worker.send(message, onSend);
      } catch (error) {
        onSend(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  function sendBestEffortRequest(input: TerminalWorkerRequestInput): void {
    void sendRequest(input).catch(() => {
      // The public terminal methods that call this are intentionally synchronous.
      // Worker failures are surfaced through awaitable manager methods and worker
      // lifecycle state; do not let fire-and-forget sends crash the daemon.
    });
  }

  function waitForWorkerClose(timeoutMs: number): Promise<boolean> {
    const complete = () =>
      workerExited &&
      workerClosed &&
      streams.every((stream) => stream.readableEnded || stream.destroyed);
    if (complete()) return Promise.resolve(true);
    return new Promise((resolve) => {
      let pendingResolve: ((value: boolean) => void) | null = resolve;
      const finish = (value: boolean) => {
        if (!pendingResolve) return;
        const settle = pendingResolve;
        pendingResolve = null;
        clearTimeout(timer);
        closeWaiters.delete(check);
        settle(value);
      };
      const check = () => {
        if (complete()) finish(true);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      closeWaiters.add(check);
    });
  }

  async function shutdownWorker(): Promise<void> {
    let failure: unknown = null;
    try {
      await sendRequest({ type: "shutdown" });
    } catch (error) {
      failure = error;
    }
    const timeoutMs = managerOptions.shutdownTimeoutMs ?? 1000;
    let closed = await waitForWorkerClose(timeoutMs);
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      if (closed) break;
      if (!workerExited) {
        shutdownSignal = signal;
        try {
          worker.kill(signal);
        } catch (error) {
          failure ??= error;
        }
      }
      closed = await waitForWorkerClose(timeoutMs);
    }
    rejectPendingRequests(new Error("Terminal worker is shut down"));
    for (const id of Array.from(recordsById.keys())) removeRecord(id);
    terminalActivityTokenById.clear();
    terminalsChangedListeners.clear();
    terminalActivityListeners.clear();
    terminalWorkspaceContributionChangedListeners.clear();
    shutdownFinished = true;
    if (closed) removeWorkerListeners();
    if (!closed) {
      throw new Error(
        `Terminal worker shutdown failed: exit=${workerExited}, close=${workerClosed}, stdio=${streams.map((stream) => stream.readableEnded || stream.destroyed).join(",")}`,
      );
    }
    if (failure || workerFailure || !shutdownAcknowledged) {
      throw (
        failure ??
        workerFailure ??
        new Error("Terminal worker native shutdown was not acknowledged")
      );
    }
  }

  function removeWorkerListeners(): void {
    worker.off("message", onWorkerMessage);
    worker.off("exit", onWorkerExit);
    worker.off("close", onWorkerClose);
    worker.off("error", onWorkerError);
    worker.off("disconnect", onWorkerDisconnect);
    for (const stream of streams) {
      stream.off("end", notifyCloseWaiters);
      stream.off("close", notifyCloseWaiters);
      stream.off("error", onWorkerError);
    }
  }

  return {
    async getTerminals(
      cwd: string,
      options?: { workspaceId?: string },
    ): Promise<TerminalSession[]> {
      assertAbsolutePath(cwd);

      // Served from the local mirror, exactly like every other parent read.
      // Terminals are bucketed by exact cwd, but an agent can open a terminal in
      // a subdirectory of the workspace. A query for the workspace root must
      // surface those too, so aggregate every bucket at or below `cwd`.
      const sessions: TerminalSession[] = [];
      for (const [bucketCwd, terminalIds] of terminalIdsByCwd) {
        if (!isSameOrDescendantPath(cwd, bucketCwd)) {
          continue;
        }
        for (const terminalId of terminalIds) {
          const session = recordsById.get(terminalId)?.session;
          if (session) {
            sessions.push(session);
          }
        }
      }

      // When the query carries a workspaceId, two workspaces sharing a cwd must
      // not see each other's terminals. A missing owner is not workspace
      // membership; unscoped callers can still list those legacy terminals.
      if (options?.workspaceId !== undefined) {
        return sessions.filter((session) => session.workspaceId === options.workspaceId);
      }
      return sessions;
    },

    async createTerminal(
      options: WorkerCreateTerminalOptions & { workspaceId: string },
    ): Promise<TerminalSession> {
      if (stopping) throw new Error("Terminal worker is shutting down");
      const terminalId = options.id ?? randomUUID();
      const activityToken = createActivityToken();
      const terminalActivityUrl = managerOptions.getTerminalActivityUrl?.() ?? null;
      terminalActivityTokenById.set(terminalId, activityToken);
      let result: {
        terminal: RequiredWorkerTerminalInfo;
        state: TerminalState;
      };
      try {
        result = (await sendRequest({
          type: "createTerminal",
          options: {
            ...options,
            id: terminalId,
            activityToken,
            activityUrl: terminalActivityUrl,
          },
        })) as {
          terminal: RequiredWorkerTerminalInfo;
          state: TerminalState;
        };
      } catch (error) {
        terminalActivityTokenById.delete(terminalId);
        throw error;
      }
      if (stopping) {
        terminalActivityTokenById.delete(terminalId);
        throw new Error("Terminal worker is shutting down");
      }
      const session = registerRecord({ info: result.terminal, state: result.state });
      return session;
    },

    registerCwdEnv(options: { cwd: string; env: Record<string, string> }): void {
      sendBestEffortRequest({
        type: "registerCwdEnv",
        cwd: options.cwd,
        env: options.env,
      });
    },

    validateTerminalActivityToken(
      terminalId: string,
      token: string,
    ): "valid" | "unknown" | "invalid" {
      const expected = terminalActivityTokenById.get(terminalId);
      if (!expected) {
        return "unknown";
      }
      return expected === token ? "valid" : "invalid";
    },

    getTerminal(id: string): TerminalSession | undefined {
      return recordsById.get(id)?.session;
    },

    async getTerminalState(
      id: string,
      options?: { scrollbackLines?: number },
    ): Promise<TerminalStateSnapshot | null> {
      const snapshot = (await sendRequest({
        type: "getTerminalState",
        terminalId: id,
        ...(options ? { options } : {}),
      })) as TerminalWorkerStateResult;
      if (snapshot && snapshot.replayPreamble !== undefined) {
        const record = recordsById.get(id);
        if (record) {
          record.replayPreamble = snapshot.replayPreamble;
        }
      }
      return snapshot;
    },

    setTerminalTitle(id: string, title: string): boolean {
      const session = recordsById.get(id)?.session;
      if (!session) {
        return false;
      }
      session.setTitle(title);
      return true;
    },

    async setTerminalActivity(id: string, state: TerminalActivityState): Promise<boolean> {
      const record = recordsById.get(id);
      if (!record) {
        return false;
      }
      await sendRequest({ type: "setActivity", terminalId: id, state });
      return true;
    },

    async clearTerminalAttention(id: string): Promise<boolean> {
      const record = recordsById.get(id);
      if (!record || record.activity?.attentionReason == null) {
        return false;
      }
      await sendRequest({ type: "clearAttention", terminalId: id });
      return true;
    },

    killTerminal(id: string): void {
      void sendRequest({ type: "killTerminal", terminalId: id }).catch(() => {
        // no-op; kill is intentionally best-effort and synchronous in the public interface.
      });
    },

    async killTerminalAndWait(
      id: string,
      options?: { gracefulTimeoutMs?: number; forceTimeoutMs?: number },
    ): Promise<void> {
      await sendRequest({
        type: "killTerminalAndWait",
        terminalId: id,
        ...(options ? { options } : {}),
      });
    },

    async captureTerminal(
      id: string,
      options?: { start?: number; end?: number; stripAnsi?: boolean },
    ): Promise<CaptureTerminalLinesResult> {
      return (await sendRequest({
        type: "captureTerminal",
        terminalId: id,
        ...(options?.start === undefined ? {} : { start: options.start }),
        ...(options?.end === undefined ? {} : { end: options.end }),
        ...(options?.stripAnsi === undefined ? {} : { stripAnsi: options.stripAnsi }),
      })) as CaptureTerminalLinesResult;
    },

    listDirectories(): string[] {
      return Array.from(terminalIdsByCwd.keys());
    },

    killAll(): void {
      if (stopping) return;
      void sendRequest({ type: "killAll" })
        .catch(() => {
          // no-op
        })
        .finally(() => {
          if (stopping || workerExited) return;
          if (worker.connected) {
            worker.disconnect();
          }
          if (!worker.killed && !workerShutdownTimer) {
            workerShutdownTimer = setTimeout(() => {
              worker.kill();
            }, 1000);
          }
        });
      for (const terminalId of Array.from(recordsById.keys())) {
        removeRecord(terminalId);
      }
    },

    shutdown(): Promise<void> {
      if (shutdownPromise) return shutdownPromise;
      stopping = true;
      if (workerShutdownTimer) clearTimeout(workerShutdownTimer);
      workerShutdownTimer = null;
      // Worker closes IPC after native join and ACK. Keep the receiving endpoint
      // open so ChildProcess.close includes remote EOF as well as exit and stdio.
      shutdownPromise = Promise.resolve().then(shutdownWorker);
      return shutdownPromise;
    },

    subscribeTerminalsChanged(listener: TerminalsChangedListener): () => void {
      terminalsChangedListeners.add(listener);
      return () => {
        terminalsChangedListeners.delete(listener);
      };
    },

    subscribeTerminalActivity(listener: TerminalActivityListener): () => void {
      terminalActivityListeners.add(listener);
      return () => {
        terminalActivityListeners.delete(listener);
      };
    },

    subscribeTerminalWorkspaceContributionChanged(
      listener: TerminalWorkspaceContributionChangedListener,
    ): () => void {
      terminalWorkspaceContributionChangedListeners.add(listener);
      return () => {
        terminalWorkspaceContributionChangedListeners.delete(listener);
      };
    },
  };
}

export function terminateWorkerTerminalManager(manager: TerminalManager): void {
  manager.killAll();
}
