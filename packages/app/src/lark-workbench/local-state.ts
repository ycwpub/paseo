import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { z } from "zod";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";

const requestSchema = z.object({
  id: z.string(),
  text: z.string(),
  state: z.enum(["sending", "unknown"]),
});
const schema = z.object({
  drafts: z.record(z.string(), z.string()),
  requests: z.record(z.string(), requestSchema),
  accounts: z.record(z.string(), z.string()),
  ai: z
    .record(
      z.string(),
      z.object({
        agentId: z.string().optional(),
        summary: z.string().optional(),
        sourceVersion: z.string(),
        sourceScope: z
          .object({
            accountId: z.string(),
            chatId: z.string(),
            threadId: z.string().optional(),
            messageIds: z.array(z.string()),
          })
          .optional(),
      }),
    )
    .default({}),
});
type Saved = z.infer<typeof schema>;
interface LocalState extends Saved {
  aiPending: Record<string, boolean>;
  setAiPending: (key: string, pending: boolean) => void;
  setAi: (key: string, result: Saved["ai"][string]) => void;
  setDraft: (key: string, text: string) => void;
  setAccount: (serverId: string, accountId: string) => void;
  beginSend: (key: string, text: string) => z.infer<typeof requestSchema>;
  settleSend: (key: string, id: string, state: "sent" | "failed" | "unknown") => void;
}
export const useWorkbenchLocalState = create<LocalState>()(
  persist(
    (set, get) => ({
      drafts: {},
      requests: {},
      accounts: {},
      ai: {},
      aiPending: {},
      setAi: (key, result) => set((state) => ({ ai: { ...state.ai, [key]: result } })),
      setAiPending: (key, pending) =>
        set((state) => ({ aiPending: { ...state.aiPending, [key]: pending } })),
      setDraft: (key, text) => set((state) => ({ drafts: { ...state.drafts, [key]: text } })),
      setAccount: (serverId, accountId) =>
        set((state) => ({ accounts: { ...state.accounts, [serverId]: accountId } })),
      beginSend: (key, text) => {
        const existing = get().requests[key];
        if (existing) return existing;
        const request = {
          id: `workbench-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          text,
          state: "sending" as const,
        };
        set((state) => ({ requests: { ...state.requests, [key]: request } }));
        return request;
      },
      settleSend: (key, id, status) =>
        set((state) => {
          const request = state.requests[key];
          if (!request || request.id !== id) return state;
          if (status === "unknown")
            return { requests: { ...state.requests, [key]: { ...request, state: "unknown" } } };
          const { [key]: _request, ...requests } = state.requests;
          // A late receipt is authoritative even when its source panel has unmounted.
          const drafts =
            status === "sent" && state.drafts[key]?.trim() === request.text
              ? { ...state.drafts, [key]: "" }
              : state.drafts;
          return { requests, drafts };
        }),
    }),
    {
      name: "lark-workbench-local",
      storage: createValidatedPersistStorage(AsyncStorage, schema),
      partialize: ({ drafts, requests, accounts, ai }) => ({ drafts, requests, accounts, ai }),
    },
  ),
);

export function useWorkbenchLocalReady() {
  return useSyncExternalStore(
    (notify) => useWorkbenchLocalState.persist.onFinishHydration(notify),
    () => useWorkbenchLocalState.persist.hasHydrated(),
    () => false,
  );
}
