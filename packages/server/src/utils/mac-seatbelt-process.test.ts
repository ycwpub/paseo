import { describe, expect, it } from "vitest";
import { resolveProjectNetworkProcess } from "./project-network-process.js";

const env = {
  PASEO_PROJECT_NETWORK_ISOLATION: "1",
  PASEO_PROJECT_PROXY_PORT: "43123",
  PASEO_PROJECT_PROXY_TOKEN: "abcdefghijklmnop",
  NO_PROXY: "*",
  no_proxy: "*",
};

describe("macOS Project process launch", () => {
  it("wraps the executable in Seatbelt and passes proxy credentials only in environment", () => {
    const result = resolveProjectNetworkProcess({
      platform: "darwin",
      command: "/bin/sh",
      args: ["-c", "curl https://example.com"],
      env,
    });
    expect(result.command).toBe("/usr/bin/sandbox-exec");
    expect(result.args.slice(-3)).toEqual(["/bin/sh", "-c", "curl https://example.com"]);
    expect(result.args.join(" ")).toContain('(remote tcp "localhost:43123")');
    expect(result.args.join(" ")).toContain("(deny network*)");
    expect(result.args.join(" ")).toContain("(deny mach-lookup)");
    expect(result.args.join(" ")).not.toContain(env.PASEO_PROJECT_PROXY_TOKEN);
    expect(result).toHaveProperty(
      "env.HTTPS_PROXY",
      "http://paseo:abcdefghijklmnop@127.0.0.1:43123",
    );
    expect(result).toHaveProperty("env.NO_PROXY", "");
    expect(result).toHaveProperty("env.no_proxy", "");
    expect(result).not.toHaveProperty("env.PASEO_PROJECT_PROXY_TOKEN");
    expect(result).not.toHaveProperty("env.PASEO_PROJECT_NETWORK_ISOLATION");
    expect(env.PASEO_PROJECT_PROXY_TOKEN).toBe("abcdefghijklmnop");
  });

  it.each(["", "0", "65536", '80")(allow network*)', "1.5"])(
    "refuses malformed port %s before any process can launch",
    (port) => {
      expect(() =>
        resolveProjectNetworkProcess({
          platform: "darwin",
          command: "/bin/sh",
          args: [],
          env: { ...env, PASEO_PROJECT_PROXY_PORT: port },
        }),
      ).toThrow("Incomplete macOS Project network isolation environment");
    },
  );

  it("fails closed for an unsupported platform when isolation was requested", () => {
    expect(() =>
      resolveProjectNetworkProcess({ platform: "win32", command: "cmd", args: [], env }),
    ).toThrow("Unsupported Project network isolation platform");
  });
});
