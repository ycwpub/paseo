import { expect, test } from "vitest";
import { Autostart, renderLaunchAgent } from "./autostart.js";

test("launch agent escapes paths, runs once at login, and preserves the selected daemon home", () => {
  const plist = renderLaunchAgent({
    label: "com.paseo.workbench",
    entrypoint: "/path/a&b/cli.js",
    node: "/usr/bin/node",
    home: "/home/paseo",
    path: "/bin:/usr/bin",
    log: "/home/paseo/launch.log",
  });
  expect(plist).toContain("a&amp;b");
  expect(plist).toContain("PASEO_HOME");
  expect(plist).toContain("<string>start</string>");
  expect(plist).not.toContain("KeepAlive");
  expect(plist).toContain("RunAtLoad");
});
test("isolated homes and unsupported platforms cannot register system login items", () => {
  expect(new Autostart("/tmp/test-home", { platform: "linux" }).status().supported).toBe(false);
  const sandbox = new Autostart("/tmp/test-home", { platform: "darwin", realHome: "/Users/me" });
  expect(sandbox.status().supported).toBe(false);
});
