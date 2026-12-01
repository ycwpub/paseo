import { useEffect, useSyncExternalStore } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { readValidatedJson } from "@/storage/validated-storage";
import {
  ProfileDefaultPreferencesSchema,
  type ProfileDefaultPreferences,
} from "./profile-default-preferences";

export const PROFILE_DEFAULTS_STORAGE_KEY = "@paseo:profile-defaults";
export type ProfileDefaultUpdate = (
  current: ProfileDefaultPreferences,
) => ProfileDefaultPreferences;
interface ProfileDefaultStorage {
  read(): Promise<unknown>;
  write(value: ProfileDefaultPreferences): Promise<void>;
}
interface PreferenceSnapshot {
  preferences: ProfileDefaultPreferences;
  isLoading: boolean;
  error: string | null;
}

export class ProfileDefaultPreferencesService {
  private snapshot: PreferenceSnapshot = { preferences: {}, isLoading: true, error: null };
  private loadPromise: Promise<ProfileDefaultPreferences> | null = null;
  private queue: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly storage: ProfileDefaultStorage) {}

  getSnapshot = (): PreferenceSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private publish(snapshot: PreferenceSnapshot): void {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }
  load(): Promise<ProfileDefaultPreferences> {
    if (!this.snapshot.isLoading && !this.snapshot.error)
      return Promise.resolve(this.snapshot.preferences);
    if (!this.loadPromise) {
      this.loadPromise = this.storage
        .read()
        .then((value) => {
          const preferences = ProfileDefaultPreferencesSchema.safeParse(value ?? {}).data ?? {};
          this.publish({ preferences, isLoading: false, error: null });
          return preferences;
        })
        .catch((error: unknown) => {
          this.publish({ preferences: {}, isLoading: false, error: String(error) });
          throw error;
        })
        .finally(() => {
          this.loadPromise = null;
        });
    }
    return this.loadPromise;
  }
  update = (update: ProfileDefaultUpdate): Promise<ProfileDefaultPreferences> => {
    const operation = this.queue.then(async () => {
      await this.load();
      const preferences = ProfileDefaultPreferencesSchema.parse(update(this.snapshot.preferences));
      await this.storage.write(preferences);
      this.publish({ preferences, isLoading: false, error: null });
      return preferences;
    });
    this.queue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  };
}

export const profileDefaultPreferencesService = new ProfileDefaultPreferencesService({
  read: () =>
    readValidatedJson(AsyncStorage, PROFILE_DEFAULTS_STORAGE_KEY, ProfileDefaultPreferencesSchema),
  write: (value) => AsyncStorage.setItem(PROFILE_DEFAULTS_STORAGE_KEY, JSON.stringify(value)),
});

export function useProfileDefaultPreferences() {
  const snapshot = useSyncExternalStore(
    profileDefaultPreferencesService.subscribe,
    profileDefaultPreferencesService.getSnapshot,
    profileDefaultPreferencesService.getSnapshot,
  );
  useEffect(() => {
    void profileDefaultPreferencesService
      .load()
      .catch((error) => console.warn("[Profile defaults] load failed", error));
  }, []);
  return { ...snapshot, updatePreferences: profileDefaultPreferencesService.update };
}
