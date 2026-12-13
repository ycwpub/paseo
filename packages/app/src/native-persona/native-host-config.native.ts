import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import * as SQLite from "expo-sqlite";
import { Alert, AppState, Linking, Platform } from "react-native";
import { z } from "zod";
import { getHostRuntimeStore, isHostRuntimeConnected } from "../runtime/host-runtime";
import { NativeHostRunner, NativeHostEnrollmentSchema, enrollNativeHost } from "./host-runner";
import { createNativePersonaAdapter } from "./native-adapter.native";
import { SQLitePersonaJournal } from "./sqlite-journal";
import type { CallSystemPort } from "./call-consumer";

export const NATIVE_HOST_SETTINGS_KEY = "persona-native-host.settings.v1";
export const NativeHostSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  serverId: z.string().min(1).nullable(),
  healthOptIn: z.boolean(),
  name: z.string().min(1).max(200),
});
export type NativeHostSettings = z.infer<typeof NativeHostSettingsSchema>;
export const defaultNativeHostSettings: NativeHostSettings = {
  enabled: false,
  serverId: null,
  healthOptIn: false,
  name: "Paseo native device",
};
export async function configureNativeHost(settings: NativeHostSettings): Promise<void> {
  await AsyncStorage.setItem(
    NATIVE_HOST_SETTINGS_KEY,
    JSON.stringify(NativeHostSettingsSchema.parse(settings)),
  );
}
async function readSettings(): Promise<NativeHostSettings> {
  const raw = await AsyncStorage.getItem(NATIVE_HOST_SETTINGS_KEY);
  return NativeHostSettingsSchema.parse(raw ? JSON.parse(raw) : defaultNativeHostSettings);
}
const key = (serverId: string) =>
  `paseo.native.device.${Array.from(serverId)
    .map((c) => c.codePointAt(0)!.toString(16))
    .join("-")}`;
const foreground = () => AppState.currentState === "active";
function confirmation(title: string, text: string): Promise<boolean> {
  if (!foreground()) return Promise.resolve(false);
  return new Promise((resolve) =>
    Alert.alert(
      title,
      text,
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
        { text: "Allow", onPress: () => resolve(foreground()) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );
}
/** Expo Paseo does not own a system communication surface or bidirectional native voice frames. */
function expoCallSystemPort(): CallSystemPort {
  return {
    ownership: () => "unsupported",
    reportIncoming: async () => {},
    join: async () => {},
    end: async () => {},
  };
}
let installed = false;
/** Reuse the application's current authenticated daemon client. No socket, hub or account login. */
export function installNativeHost(): void {
  if (installed || !["ios", "android"].includes(Platform.OS)) return;
  installed = true;
  const store = getHostRuntimeStore();
  let current:
    | {
        runner: NativeHostRunner;
        abort: AbortController;
        reset(): Promise<void>;
        client: unknown;
        settings: string;
        database: SQLite.SQLiteDatabase;
        url: { remove(): void };
      }
    | undefined;
  let syncing = false;
  let rejected = "";
  let rejectedClient: unknown;
  let preparing: { abort: AbortController; serverId: string; client: unknown } | undefined;
  const onError = (error: unknown) => console.error("[PersonaNativeHost]", error);
  const stop = async () => {
    const host = current;
    current = undefined;
    if (!host) return;
    host.abort.abort();
    host.url.remove();
    await host.runner.stop();
    await host.reset();
    // Join only for resource disposal, never block logout on OS authorization UI.
    void host.runner
      .whenIdle()
      .finally(() => host.database.closeAsync())
      .catch(onError);
  };
  const start = async (
    settings: NativeHostSettings,
    client: NonNullable<ReturnType<typeof store.getClient>>,
    serialized: string,
  ) => {
    const abort = new AbortController();
    const serverId = settings.serverId!;
    preparing = { abort, serverId, client };
    const requireLive = () => {
      if (
        abort.signal.aborted ||
        !foreground() ||
        !isHostRuntimeConnected(store.getSnapshot(serverId)) ||
        store.getClient(serverId) !== client
      )
        throw new Error("Native enrollment session ended");
    };
    const storageKey = key(serverId);
    const saved = await SecureStore.getItemAsync(storageKey);
    requireLive();
    const enrollment = saved
      ? NativeHostEnrollmentSchema.parse(JSON.parse(saved))
      : await enrollNativeHost(
          client,
          { name: settings.name, platform: Platform.OS },
          () =>
            confirmation(
              "Pair Native Device",
              `Allow this device to execute confirmed native requests for ${serverId}? Health is ${settings.healthOptIn ? "separately enabled" : "disabled"}.`,
            ),
          abort.signal,
        );
    requireLive();
    if (!saved) await SecureStore.setItemAsync(storageKey, JSON.stringify(enrollment));
    requireLive();
    const adapter = createNativePersonaAdapter({
      ownerId: enrollment.ownerId,
      deviceId: enrollment.deviceId,
      healthOptIn: settings.healthOptIn,
      callbackScheme: "paseo",
    });
    let database: SQLite.SQLiteDatabase | undefined;
    try {
      await adapter.initialize();
      requireLive();
      // Android screen/control authorization and retained-notification reading are session-gated.
      // iOS advertises no screen tools, so the accessibility gate call is a no-op there.
      const advertised = await adapter.capabilities();
      requireLive();
      adapter.installScreenGate(advertised.some((t) => t.startsWith("screen.")));
      adapter.setNotificationRetention(advertised.includes("notifications.read_retained"));
      if (JSON.stringify(await readSettings()) !== serialized)
        throw new Error("Native host settings changed during enrollment");
      requireLive();
      database = await SQLite.openDatabaseAsync(`persona-native-${key(serverId)}.db`);
      const journal = new SQLitePersonaJournal(database, enrollment.ownerId, enrollment.deviceId);
      await journal.initialize();
      requireLive();
      const runner = new NativeHostRunner({
        client,
        enrollment,
        name: settings.name,
        platform: Platform.OS,
        adapter,
        journal,
        healthOptIn: settings.healthOptIn,
        foreground,
        signal: abort.signal,
        confirm: (call) =>
          confirmation("Confirm Native Action", `${call.tool}\n${JSON.stringify(call.args)}`),
        onError,
        // Urgent calls are capability-gated: Expo advertises no ringing/voice/notification
        // delivery surface, so the consumer polls an empty queue instead of fabricating pickup.
        calls: {
          system: expoCallSystemPort(),
          onVoiceStart: async () => false,
          onVoiceStop: async () => {},
          register: { ringing: false, voice: false, notifications: false },
        },
      });
      current = {
        runner,
        abort,
        reset: adapter.reset,
        client,
        settings: serialized,
        database,
        url: Linking.addEventListener("url", ({ url }) => {
          void adapter.receiveURL(url).catch(onError);
        }),
      };
      await runner.start();
    } catch (error) {
      if (!current) {
        await adapter.reset();
        await database?.closeAsync();
      }
      throw error;
    }
  };
  const sync = async () => {
    if (syncing) return;
    syncing = true;
    let attempted = "";
    let attemptedClient: unknown;
    try {
      const settings = await readSettings();
      const serialized = JSON.stringify(settings);
      const snapshot = settings.serverId ? store.getSnapshot(settings.serverId) : null;
      const client = settings.serverId ? store.getClient(settings.serverId) : null;
      if (!settings.enabled || !settings.serverId || !isHostRuntimeConnected(snapshot) || !client) {
        rejected = "";
        rejectedClient = undefined;
        await stop();
        return;
      }
      attempted = serialized;
      attemptedClient = client;
      if (
        current &&
        (current.abort.signal.aborted ||
          current.client !== client ||
          current.settings !== serialized)
      )
        await stop();
      if (current) {
        await current.runner.tick();
        return;
      }
      if ((rejected === serialized && rejectedClient === client) || !foreground()) return;
      await start(settings, client, serialized);
    } catch (error) {
      onError(error);
      rejected = attempted;
      rejectedClient = attemptedClient;
      await stop();
    } finally {
      preparing = undefined;
      syncing = false;
    }
  };
  // Session loss revokes the OS lease immediately, independent of the polling interval.
  store.subscribeAll(() => {
    if (
      preparing &&
      (!isHostRuntimeConnected(store.getSnapshot(preparing.serverId)) ||
        store.getClient(preparing.serverId) !== preparing.client)
    )
      preparing.abort.abort();
    if (current) {
      const settings = NativeHostSettingsSchema.parse(JSON.parse(current.settings));
      if (
        !settings.serverId ||
        !isHostRuntimeConnected(store.getSnapshot(settings.serverId)) ||
        store.getClient(settings.serverId) !== current.client
      )
        current.abort.abort();
    }
    void sync();
  });
  setInterval(() => {
    void sync();
  }, 500);
  void sync();
}
