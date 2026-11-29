import { expect, test } from "vitest";
import { localBrowserDaemonTarget } from "./browser-egress.js";

test("browser egress can only acquire credentials from a local daemon endpoint", () => {
  expect(localBrowserDaemonTarget("0.0.0.0:6767")).toEqual({ url: "ws://127.0.0.1:6767/ws" });
  expect(localBrowserDaemonTarget("unix:///tmp/paseo.sock")).toEqual({
    url: "ws://localhost/ws",
    socketPath: "/tmp/paseo.sock",
  });
  expect(() => localBrowserDaemonTarget("example.com:6767")).toThrow(/local daemon/);
  expect(() => localBrowserDaemonTarget("ssh://example.com")).toThrow(/local daemon/);
});
