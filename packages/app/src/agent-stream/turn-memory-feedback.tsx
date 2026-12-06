import React, { createContext, useCallback, useContext, useMemo, type ReactNode } from "react";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { useMemory } from "@/hooks/use-memory";
import { useHostFeature } from "@/runtime/host-features";
import { getAssistantReply, type StreamItem } from "@/types/stream";
import { TurnMemorySources } from "./turn-memory-sources";

type FeedbackValue = "helpful" | "unhelpful" | "outdated" | "incorrect";
type MemoryState = ReturnType<typeof useMemory>;
interface TurnMemoryContextValue {
  agentId: string;
  memory: MemoryState["memory"];
  isMutating: boolean;
  error: string | null;
  onFeedback: (id: string, value: FeedbackValue) => Promise<void>;
}

const TurnMemoryContext = createContext<TurnMemoryContextValue | null>(null);

export function TurnMemoryProvider({
  serverId,
  agentId,
  readOnly = false,
  children,
}: {
  serverId: string;
  agentId: string;
  readOnly?: boolean;
  children: ReactNode;
}) {
  const active = useRetainedPanelActive();
  const supported = useHostFeature(serverId, "memory");
  const { memory, isConnected, isMutating, mutationError, updateMemory } = useMemory(serverId, {
    enabled: active && supported,
  });
  const canFeedback = active && supported && isConnected && !readOnly;
  const onFeedback = useCallback(
    async (id: string, value: FeedbackValue) => {
      if (!canFeedback) return;
      try {
        await updateMemory({ feedback: [{ id, value }] });
      } catch {
        // The shared mutation owner exposes the error to source panels.
      }
    },
    [canFeedback, updateMemory],
  );
  const value = useMemo<TurnMemoryContextValue | null>(
    () =>
      supported
        ? {
            agentId,
            memory,
            isMutating: isMutating || !canFeedback,
            error: mutationError?.message ?? null,
            onFeedback,
          }
        : null,
    [agentId, memory, isMutating, canFeedback, mutationError, onFeedback, supported],
  );
  return <TurnMemoryContext.Provider value={value}>{children}</TurnMemoryContext.Provider>;
}

export function TurnMemoryFeedback({ item }: { item: StreamItem | undefined }) {
  const context = useContext(TurnMemoryContext);
  const reply = getAssistantReply(item);
  if (!context || !reply) return null;
  return <TurnMemorySources {...context} assistantMessageId={reply.messageId ?? reply.id} />;
}
