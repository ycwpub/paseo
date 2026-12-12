import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface GlobalSnapshot {
  Notification: unknown;
  CustomEvent: unknown;
  dispatchEvent: unknown;
  focus: unknown;
  location: unknown;
}

const originalGlobals: GlobalSnapshot = {
  Notification: (globalThis as { Notification?: unknown }).Notification,
  CustomEvent: (globalThis as { CustomEvent?: unknown }).CustomEvent,
  dispatchEvent: (globalThis as { dispatchEvent?: unknown }).dispatchEvent,
  focus: (globalThis as { focus?: unknown }).focus,
  location: (globalThis as { location?: unknown }).location,
};

async function loadModuleForPlatform(
  platform: "web" | "ios" | "android",
  options?: {
    desktopHost?: {
      notification?: {
        sendNotification?: (payload: {
          title: string;
          body?: string;
          data?: Record<string, unknown>;
        }) => Promise<boolean>;
      };
    } | null;
  },
) {
  vi.resetModules();
  vi.doMock("react-native", () => ({ Platform: { OS: platform } }));
  vi.doMock("@/desktop/host", () => ({
    getDesktopHost: () => options?.desktopHost ?? null,
  }));
  vi.doMock("expo-asset", () => ({
    Asset: {
      fromModule: vi.fn(() => ({
        uri: "http://localhost:8081/packages/app/assets/images/notification-icon.png",
      })),
    },
  }));
  return import("./os-notifications");
}

function restoreGlobals(): void {
  (globalThis as { Notification?: unknown }).Notification = originalGlobals.Notification;
  (globalThis as { CustomEvent?: unknown }).CustomEvent = originalGlobals.CustomEvent;
  (globalThis as { dispatchEvent?: unknown }).dispatchEvent = originalGlobals.dispatchEvent;
  (globalThis as { focus?: unknown }).focus = originalGlobals.focus;
  (globalThis as { location?: unknown }).location = originalGlobals.location;
}

describe("sendOsNotification", () => {
  beforeEach(() => {
    class MockCustomEvent<T = unknown> {
      type: string;
      detail: T;
      cancelable: boolean;
      defaultPrevented = false;

      constructor(type: string, init?: { detail?: T; cancelable?: boolean }) {
        this.type = type;
        this.detail = (init?.detail ?? null) as T;
        this.cancelable = init?.cancelable ?? false;
      }

      preventDefault(): void {
        if (this.cancelable) {
          this.defaultPrevented = true;
        }
      }
    }

    (globalThis as { CustomEvent?: unknown }).CustomEvent = MockCustomEvent;
    (globalThis as { focus?: unknown }).focus = vi.fn();
  });

  afterEach(() => {
    vi.doUnmock("react-native");
    vi.restoreAllMocks();
    vi.resetModules();
    restoreGlobals();
  });

  it("does not present after ownership is lost while web permission is pending", async () => {
    let resolvePermission!: (permission: string) => void;
    const create = vi.fn();
    class Notification {
      static permission = "default";
      static requestPermission = () =>
        new Promise<string>((resolve) => {
          resolvePermission = resolve;
        });
      constructor() {
        create();
      }
    }
    (globalThis as { Notification?: unknown }).Notification = Notification;
    const { sendOsNotification } = await loadModuleForPlatform("web");
    let current = true;
    const pending = sendOsNotification({ title: "Budget" }, () => current);
    await vi.waitFor(() => expect(resolvePermission).toBeTypeOf("function"));
    current = false;
    resolvePermission("granted");
    expect(await pending).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects a retired owner before calling the desktop bridge", async () => {
    const sendNotification = vi.fn(async () => true);
    const { sendOsNotification } = await loadModuleForPlatform("web", {
      desktopHost: { notification: { sendNotification } },
    });
    expect(await sendOsNotification({ title: "Budget" }, () => false)).toBe(false);
    expect(sendNotification).not.toHaveBeenCalled();
  });
});
