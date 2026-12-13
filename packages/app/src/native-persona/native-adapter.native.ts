import { requireOptionalNativeModule } from "expo-modules-core";
import { DeviceToolOutcomeSchema } from "../../../protocol/src/device-tools.js";
import {
  NativeHostToolSchema,
  type NativeHostCall as DeviceToolCall,
} from "../../../protocol/src/persona-rpc.js";
import type { PersonaAdapter } from "./executor.js";

interface NativeDevice {
  configureHost?(identity: {
    ownerId: string;
    deviceId: string;
    healthOptIn: boolean;
    callbackScheme: string;
  }): Promise<void>;
  resetHost?(): Promise<void>;
  receiveURL?(url: string): Promise<boolean>;
  capabilities(): Promise<string[]>;
  execute(
    call: DeviceToolCall,
    context: { executionId: string; expiresAt: number },
  ): Promise<unknown>;
  cancelExecution(executionId: string, expiresAt: number): void;
  /** Android accessibility screen gate; process-wide default-deny until installed. */
  installScreenGate?(enabled: boolean): void;
  clearScreenGate?(): void;
  setNotificationRetention?(enabled: boolean): void;
}
let sequence = 0;
export function createNativePersonaAdapter(identity?: {
  ownerId: string;
  deviceId: string;
  healthOptIn: boolean;
  callbackScheme: string;
}): PersonaAdapter & {
  initialize(): Promise<void>;
  reset(): Promise<void>;
  receiveURL(url: string): Promise<boolean>;
  installScreenGate(enabled: boolean): void;
  clearScreenGate(): void;
  setNotificationRetention(enabled: boolean): void;
} {
  const native = requireOptionalNativeModule<NativeDevice>("PersonaDevice");
  return {
    initialize: async () => {
      if (!native) throw new Error("PersonaDevice is not linked in this build");
      if (identity && native?.configureHost) await native.configureHost(identity);
    },
    reset: async () => {
      await native?.resetHost?.();
      native?.clearScreenGate?.();
    },
    receiveURL: async (url) => (native?.receiveURL ? native.receiveURL(url) : false),
    installScreenGate: (enabled) => {
      native?.installScreenGate?.(enabled);
    },
    clearScreenGate: () => {
      native?.clearScreenGate?.();
    },
    setNotificationRetention: (enabled) => {
      native?.setNotificationRetention?.(enabled);
    },
    capabilities: async () =>
      native
        ? (await native.capabilities())
            .flatMap((v) => {
              const parsed = NativeHostToolSchema.safeParse(v);
              return parsed.success ? [parsed.data] : [];
            })
            .filter((t) => !t.startsWith("health.") || identity?.healthOptIn === true)
        : [],
    execute: async (call, context) => {
      if (
        call.tool === "system.shortcut" ||
        (call.tool.startsWith("health.") && identity?.healthOptIn !== true)
      )
        return {
          status: "failed",
          error: {
            code: "permission_denied",
            message: "Use the owner-scoped shortcut allowlist or separately opt into Health",
          },
        };
      if (!native)
        return {
          status: "failed",
          error: { code: "unavailable", message: "PersonaDevice is not linked in this build" },
        };
      if (context.signal.aborted || !context.currentAuthority() || context.expiresAt <= Date.now())
        return {
          status: "failed",
          error: { code: "unavailable", message: "Native authority ended" },
        };
      const executionId = `${context.executionId}/${++sequence}`;
      const cancel = () => native.cancelExecution(executionId, context.expiresAt);
      context.signal.addEventListener("abort", cancel, { once: true });
      try {
        // Native keeps the revocable lease across OS authorization waits and checks at commit.
        const result = await native.execute(call, { executionId, expiresAt: context.expiresAt });
        // The completion-aware native shortcut reports uncertainty, never fabricated success.
        if (typeof result === "object" && result && "error" in result) {
          const error = result.error as { code?: string; message?: string };
          if (error?.code === "completion_unknown")
            return DeviceToolOutcomeSchema.parse({
              status: "unknown",
              error: { ...error, code: "native_error" },
            });
        }
        return DeviceToolOutcomeSchema.parse(result);
      } finally {
        context.signal.removeEventListener("abort", cancel);
      }
    },
  };
}
