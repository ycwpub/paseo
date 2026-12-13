import { useCallback, useEffect, useRef, useState } from "react";
import type {
  QueuedInputProjection,
  QueuedInputResources,
  QueuedInputStatus,
} from "@getpaseo/protocol/queued-input-messages";
import {
  classifyQueuedInputStatus,
  promptToText,
  sortQueuedInputs,
  type DaemonQueueStatusKind,
} from "@/composer/daemon-queue-model";

export interface DaemonQueuedInputEntry {
  inputId: string;
  revision: number;
  status: QueuedInputStatus;
  statusKind: DaemonQueueStatusKind;
  prompt: string | unknown[];
  text: string;
  resources: QueuedInputResources;
  nativeTurnId?: string;
}

/**
 * Narrow structural port over `DaemonClient`'s queued-input operations. Kept as
 * an interface so the hook is fake-able in isolation; `DaemonClient` satisfies
 * it structurally. Every operation reads/writes the daemon R3 store — never a
 * local model.
 */
export interface DaemonQueuedInputPort {
  listQueuedInputs(agentId: string): Promise<{ records: QueuedInputProjection[] }>;
  editQueuedInput(
    agentId: string,
    inputId: string,
    revision: number,
    changes: { prompt?: string | unknown[]; resources?: QueuedInputResources },
  ): Promise<{ record: QueuedInputProjection | null }>;
  reorderQueuedInputs(
    agentId: string,
    entries: Array<{ inputId: string; revision: number }>,
  ): Promise<{ error?: string }>;
  deleteQueuedInput(
    agentId: string,
    inputId: string,
    revision: number,
  ): Promise<{ record: QueuedInputProjection | null }>;
  steerQueuedInput(
    agentId: string,
    expectedTurnId: string,
    prompt: string | unknown[],
  ): Promise<{ status: "accepted" | "unavailable" | "unknown"; expectedTurnId: string }>;
  reconcileQueuedInput(
    agentId: string,
    inputId: string,
  ): Promise<{ record: QueuedInputProjection | null }>;
}

export type DaemonQueuePhase = "loading" | "ready" | "error" | "no-capability";

export interface UseDaemonQueuedInputInput {
  client: DaemonQueuedInputPort | null;
  agentId: string;
  /** Capability checked once at the owning host entry (frozen server info). */
  enabled: boolean;
  /** Draft store keys do not address a daemon agent until creation completes. */
  hasAgent: boolean;
}

export interface UseDaemonQueuedInputResult {
  entries: readonly DaemonQueuedInputEntry[];
  phase: DaemonQueuePhase;
  error: string | null;
  refresh: () => void;
  edit: (
    inputId: string,
    revision: number,
    changes: { prompt?: string | unknown[]; resources?: QueuedInputResources },
  ) => Promise<void>;
  reorder: (entries: readonly { inputId: string; revision: number }[]) => Promise<void>;
  remove: (inputId: string, revision: number) => Promise<void>;
  steer: (
    inputId: string,
    expectedTurnId: string,
  ) => Promise<"accepted" | "unavailable" | "unknown">;
  reconcile: (inputId: string) => Promise<void>;
}

function toEntry(record: QueuedInputProjection): DaemonQueuedInputEntry {
  return {
    inputId: record.inputId,
    revision: record.revision,
    status: record.status,
    statusKind: classifyQueuedInputStatus(record.status),
    prompt: record.prompt,
    text: promptToText(record.prompt),
    resources: record.resources,
    ...(record.nativeTurnId ? { nativeTurnId: record.nativeTurnId } : {}),
  };
}

const NO_CLIENT_ERROR = "Host disconnected";

/**
 * Sync hook binding the visible composer queue to the daemon's authoritative
 * queued-input state. It lists once per (client, agent, capability) entry and
 * after each successful mutation; it never re-lists on a plain re-render and
 * never retries a failed mutation (the caller reconciles truthfully). A
 * monotonic sequence fence drops stale responses from a previous host/client.
 */
export function useDaemonQueuedInput(input: UseDaemonQueuedInputInput): UseDaemonQueuedInputResult {
  const { client, agentId } = input;
  const enabled = input.enabled && input.hasAgent;
  const [entries, setEntries] = useState<DaemonQueuedInputEntry[]>([]);
  const [phase, setPhase] = useState<DaemonQueuePhase>("loading");
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);
  const entriesRef = useRef<DaemonQueuedInputEntry[]>([]);
  entriesRef.current = entries;

  const latest = useRef({ client, agentId, enabled });
  latest.current = { client, agentId, enabled };

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    const { client: activeClient, agentId: activeAgentId, enabled: isEnabled } = latest.current;
    if (!isEnabled) {
      setEntries([]);
      setPhase("no-capability");
      setError(null);
      return;
    }
    if (!activeClient) {
      setEntries([]);
      setPhase("error");
      setError(NO_CLIENT_ERROR);
      return;
    }
    try {
      const payload = await activeClient.listQueuedInputs(activeAgentId);
      if (seq !== seqRef.current) return;
      setEntries(sortQueuedInputs(payload.records).map(toEntry));
      setPhase("ready");
      setError(null);
    } catch (err) {
      if (seq !== seqRef.current) return;
      setEntries([]);
      setPhase("error");
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [client, agentId, enabled, load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  const edit = useCallback(
    async (
      inputId: string,
      revision: number,
      changes: { prompt?: string | unknown[]; resources?: QueuedInputResources },
    ) => {
      const activeClient = latest.current.client;
      if (!activeClient) throw new Error(NO_CLIENT_ERROR);
      await activeClient.editQueuedInput(latest.current.agentId, inputId, revision, changes);
      await load();
    },
    [load],
  );

  const reorder = useCallback(
    async (orderedEntries: readonly { inputId: string; revision: number }[]) => {
      const activeClient = latest.current.client;
      if (!activeClient) throw new Error(NO_CLIENT_ERROR);
      await activeClient.reorderQueuedInputs(latest.current.agentId, [...orderedEntries]);
      await load();
    },
    [load],
  );

  const remove = useCallback(
    async (inputId: string, revision: number) => {
      const activeClient = latest.current.client;
      if (!activeClient) throw new Error(NO_CLIENT_ERROR);
      await activeClient.deleteQueuedInput(latest.current.agentId, inputId, revision);
      await load();
    },
    [load],
  );

  const steer = useCallback(async (inputId: string, expectedTurnId: string) => {
    const activeClient = latest.current.client;
    if (!activeClient) throw new Error(NO_CLIENT_ERROR);
    const entry = entriesRef.current.find((candidate) => candidate.inputId === inputId);
    if (!entry) throw new Error("Queued input missing");
    const result = await activeClient.steerQueuedInput(
      latest.current.agentId,
      expectedTurnId,
      entry.prompt,
    );
    return result.status;
  }, []);

  const reconcile = useCallback(
    async (inputId: string) => {
      const activeClient = latest.current.client;
      if (!activeClient) throw new Error(NO_CLIENT_ERROR);
      // Same-id reconciliation; never a fresh-id retry.
      await activeClient.reconcileQueuedInput(latest.current.agentId, inputId);
      await load();
    },
    [load],
  );

  return { entries, phase, error, refresh, edit, reorder, remove, steer, reconcile };
}
