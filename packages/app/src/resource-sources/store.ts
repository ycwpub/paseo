import AsyncStorage from "@react-native-async-storage/async-storage";
import { z } from "zod";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import type { ResourceSourceKind } from "./model";

interface ResourceSourceStoreState {
  selections: Record<string, string>;
  lastCheckedAt: Record<string, number>;
  setSelection: (key: string, value: string) => void;
  setLastCheckedAt: (key: string, value: number) => void;
}

const ResourceSourcePersistedStateSchema = z.strictObject({
  selections: z.record(z.string(), z.string()),
  lastCheckedAt: z.record(z.string(), z.number()),
});

export function resourceSourceSelectionKey(serverId: string, kind: ResourceSourceKind): string {
  return `${serverId}:${kind}`;
}

export const useResourceSourceStore = create<ResourceSourceStoreState>()(
  persist(
    (set) => ({
      selections: {},
      lastCheckedAt: {},
      setSelection: (key, value) =>
        set((state) => ({ selections: { ...state.selections, [key]: value } })),
      setLastCheckedAt: (key, value) =>
        set((state) => ({ lastCheckedAt: { ...state.lastCheckedAt, [key]: value } })),
    }),
    {
      name: "resource-source-updates",
      storage: createValidatedPersistStorage(AsyncStorage, ResourceSourcePersistedStateSchema),
      partialize: (state) => ({
        selections: state.selections,
        lastCheckedAt: state.lastCheckedAt,
      }),
    },
  ),
);
