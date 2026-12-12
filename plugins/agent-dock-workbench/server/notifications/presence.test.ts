// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import {
  contributeNotificationPresence,
  startNotificationPresence,
} from "../../client/notifications.js";

const native = vi.hoisted(() => ({
  currentState: "active",
  remove: vi.fn(),
  changed: undefined as undefined | (() => void),
}));
vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return native.currentState;
    },
    addEventListener: (_event: string, listener: () => void) => {
      native.changed = listener;
      return { remove: native.remove };
    },
  },
}));
const stops: (() => void)[] = [];
afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  vi.useRealTimers();
  vi.restoreAllMocks();
  native.currentState = "active";
  native.changed = undefined;
});
async function flush() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}
test("registration reports focus without mounting a panel and survives section navigation", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const rpc = vi.fn().mockResolvedValue({});
  const stop = contributeNotificationPresence({ rpc } as Pick<PluginClientContext, "rpc">);
  stops.push(stop);
  await flush();
  expect(rpc).toHaveBeenLastCalledWith(
    expect.objectContaining({ name: "notifications.presence" }),
    expect.objectContaining({ focused: true }),
  );
  window.dispatchEvent(new Event("blur"));
  await flush();
  expect(rpc).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ focused: false }),
  );
  window.dispatchEvent(new Event("focus"));
  await flush();
  vi.advanceTimersByTime(10000);
  await flush();
  expect(rpc).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ focused: true }),
  );
  stop();
  await flush();
  expect(rpc).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ focused: false }),
  );
  const count = rpc.mock.calls.length;
  window.dispatchEvent(new Event("focus"));
  vi.advanceTimersByTime(20000);
  await flush();
  expect(rpc).toHaveBeenCalledTimes(count);
});
test("visible but unfocused windows do not suppress notifications; hidden focused windows are away", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const report = vi.fn().mockResolvedValue({});
  stops.push(startNotificationPresence(report));
  await flush();
  expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ focused: false }));
  focus.mockReturnValue(true);
  visible.mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  await flush();
  expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ focused: false }));
  visible.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  await flush();
  expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ focused: true }));
});
test("each client uses an independent presence identity and unregistering one leaves the other live", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const first = vi.fn().mockResolvedValue({}),
    second = vi.fn().mockResolvedValue({});
  const stopFirst = startNotificationPresence(first),
    stopSecond = startNotificationPresence(second);
  stops.push(stopFirst, stopSecond);
  await flush();
  expect(first.mock.calls[0]![0].clientId).not.toBe(second.mock.calls[0]![0].clientId);
  stopFirst();
  window.dispatchEvent(new Event("focus"));
  await flush();
  expect(first).toHaveBeenLastCalledWith(expect.objectContaining({ focused: false }));
  expect(second).toHaveBeenLastCalledWith(expect.objectContaining({ focused: true }));
});
test("native presence follows AppState and releases on cleanup", async () => {
  const report = vi.fn().mockResolvedValue({});
  const stop = startNotificationPresence(report, { web: false });
  stops.push(stop);
  await flush();
  expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ focused: true }));
  native.currentState = "background";
  native.changed?.();
  await flush();
  expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ focused: false }));
  stop();
  expect(native.remove).toHaveBeenCalled();
});
