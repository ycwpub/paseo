import { afterEach, beforeEach, expect, test, vi } from "vitest";

const f = vi.hoisted(() => ({
  settings: {
    enabled: true,
    serverId: "fixture-server",
    healthOptIn: false,
    name: "Fixture phone",
  },
  connected: true,
  subscription: undefined as (() => void) | undefined,
  alert: vi.fn(),
  mutate: vi.fn(),
  initialize: vi.fn(),
  reset: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  tick: vi.fn(),
  getCredential: vi.fn(),
  setCredential: vi.fn(),
  close: vi.fn(),
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => JSON.stringify(f.settings), setItem: vi.fn() },
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: f.getCredential,
  setItemAsync: f.setCredential,
}));
vi.mock("expo-sqlite", () => ({ openDatabaseAsync: async () => ({ closeAsync: f.close }) }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  AppState: { currentState: "active" },
  Alert: { alert: f.alert },
  Linking: { addEventListener: () => ({ remove: vi.fn() }) },
}));
vi.mock("../runtime/host-runtime", () => {
  const client = { personaMutate: f.mutate };
  return {
    isHostRuntimeConnected: () => f.connected,
    getHostRuntimeStore: () => ({
      getSnapshot: () => ({}),
      getClient: () => client,
      subscribeAll: (cb: () => void) => {
        f.subscription = cb;
      },
    }),
  };
});
vi.mock("./host-runner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./host-runner")>();
  return {
    ...actual,
    NativeHostRunner: class {
      start = f.start;
      stop = f.stop;
      tick = f.tick;
      whenIdle = async () => {};
    },
  };
});
vi.mock("./native-adapter.native", () => ({
  createNativePersonaAdapter: () => ({
    initialize: f.initialize,
    reset: f.reset,
    receiveURL: vi.fn(),
  }),
}));
vi.mock("./sqlite-journal", () => ({
  SQLitePersonaJournal: class {
    initialize = async () => {};
  },
}));
let interval: (() => void) | undefined;
beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  f.connected = true;
  f.settings.enabled = true;
  f.subscription = undefined;
  interval = undefined;
  vi.spyOn(globalThis, "setInterval").mockImplementation((cb) => {
    interval = cb as () => void;
    return 1 as unknown as ReturnType<typeof setInterval>;
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  f.mutate.mockImplementation(async (_module, operation) => {
    if (operation === "enroll") return { pairId: "pair", nonce: "a".repeat(64) };
    if (operation === "approve") return { approved: true };
    if (operation === "redeem")
      return {
        nativeToken: "b".repeat(64),
        ownerId: "owner",
        deviceId: "device",
        principalId: "device:device",
      };
    throw new Error("Unexpected fixture RPC");
  });
});
afterEach(() => vi.restoreAllMocks());

test("disabled settings do not request enrollment or initialize native modules", async () => {
  f.settings.enabled = false;
  (await import("./native-host-config.native")).installNativeHost();
  await vi.waitFor(() => expect(interval).toBeDefined());
  expect(f.mutate).not.toHaveBeenCalled();
  expect(f.initialize).not.toHaveBeenCalled();
});

test("declining pairing is not prompted again every poll", async () => {
  f.alert.mockImplementation((_title, _text, buttons) => buttons[0].onPress());
  (await import("./native-host-config.native")).installNativeHost();
  await vi.waitFor(() => expect(console.error).toHaveBeenCalled());
  interval!();
  await new Promise((resolve) => setTimeout(resolve, 0));
  interval!();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(f.alert).toHaveBeenCalledTimes(1);
  expect(f.initialize).not.toHaveBeenCalled();
  expect(f.mutate.mock.calls.map((c) => c[1])).toEqual(["enroll", "approve"]);
});

test("logout while the pairing alert is open cannot redeem or start a host", async () => {
  let allow: (() => void) | undefined;
  f.alert.mockImplementation((_title, _text, buttons) => {
    allow = buttons[1].onPress;
  });
  (await import("./native-host-config.native")).installNativeHost();
  await vi.waitFor(() => expect(allow).toBeDefined());
  f.connected = false;
  f.subscription!();
  allow!();
  await vi.waitFor(() => expect(console.error).toHaveBeenCalled());
  expect(f.mutate.mock.calls.map((c) => c[1])).toEqual(["enroll"]);
  expect(f.setCredential).not.toHaveBeenCalled();
  expect(f.start).not.toHaveBeenCalled();
});

test("logout during module initialization resets it without constructing a host", async () => {
  f.getCredential.mockResolvedValue(
    JSON.stringify({
      nativeToken: "b".repeat(64),
      ownerId: "owner",
      deviceId: "device",
      principalId: "device:device",
    }),
  );
  let finish!: () => void;
  f.initialize.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  (await import("./native-host-config.native")).installNativeHost();
  await vi.waitFor(() => expect(f.initialize).toHaveBeenCalled());
  f.connected = false;
  f.subscription!();
  finish();
  await vi.waitFor(() => expect(f.reset).toHaveBeenCalled());
  expect(f.start).not.toHaveBeenCalled();
});
