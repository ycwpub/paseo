import { expect, it } from "vitest";
import { launchdPlist, launchdLabel, nativeFerryPlist } from "./launchd.js";
import { canonicalizeFerry, ferryEnvironment } from "./ferry.js";
import { initialRuntime } from "./store.js";
import { scheduleRestart } from "./worker.js";

const config = {
  id: "ferry",
  name: "Ferry",
  command: "ferry start --port 8790",
  cwd: "/tmp",
  port: 18992,
  autoStart: false,
  autoRestart: false,
  kind: "ferry" as const,
  startupTimeoutMs: 10000,
  stopTimeoutMs: 10000,
};
it("rejects unsupported native Ferry restart but supports a scoped native login job", () => {
  expect(() => canonicalizeFerry({ ...config, autoRestart: true })).toThrow("unsupported");
  const native = nativeFerryPlist("/tmp/private", {
    ...canonicalizeFerry(config),
    id: "ferry",
    autoStart: true,
  });
  expect(native).toContain("__daemon");
  expect(native).toContain("FERRY_HOME");
  expect(native).not.toContain("com.ad.ferry");
  expect(native).not.toContain("worker-entrypoint");
});
it("canonicalizes Ferry to edited port and isolates both native home and Ferry state", () => {
  expect(canonicalizeFerry(config)).toMatchObject({
    command: "ferry start --port 18992",
    healthUrl: "http://127.0.0.1:18992/v1/models",
  });
  expect(ferryEnvironment("/tmp/private", "ferry").FERRY_HOME).toBe(
    "/tmp/private/services/ferry/ferry-home",
  );
  expect(ferryEnvironment("/tmp/private", "ferry").HOME).toBe(
    "/tmp/private/services/ferry/ferry-home/user-home",
  );
});
it("uses only a home-specific Paseo launchd label with no competing service restart policy", () => {
  expect(launchdLabel("/tmp/a", "ferry")).not.toBe(launchdLabel("/tmp/b", "ferry"));
  const plist = launchdPlist("/tmp/a&b", config);
  expect(plist).toContain("--login");
  expect(plist).toContain("a&amp;b");
  expect(plist).toContain("<key>RunAtLoad</key><true/>");
  expect(plist).toContain("<key>KeepAlive</key><false/>");
  expect(plist).not.toContain("com.ad.ferry");
});
it("persists a five-restart budget and pauses the sixth attempt with bounded backoff", () => {
  const runtime = initialRuntime();
  for (let index = 0; index < 5; index++) {
    expect(scheduleRestart(runtime, 100000 + index)).toBe(true);
    expect(runtime.nextRestartAt - (100000 + index)).toBeLessThanOrEqual(60000);
    runtime.restartTimes.push(100000 + index);
  }
  const restored = JSON.parse(JSON.stringify(runtime));
  expect(scheduleRestart(restored, 100010)).toBe(false);
  expect(restored.status).toBe("paused");
});
