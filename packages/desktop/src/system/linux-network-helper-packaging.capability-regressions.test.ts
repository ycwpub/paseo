import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const desktopRoot = path.resolve(import.meta.dirname, "../..");

describe("Linux Project network helper packaging", () => {
  it("ships the helper source, hardened build, and escape test", () => {
    const requiredFiles = [
      "native/network-helper/linux/paseo-network-helper.c",
      "scripts/build-linux-network-helper.mjs",
      "scripts/test-linux-network-helper.sh",
    ];

    expect(
      requiredFiles.filter(
        (relativePath) => !existsSync(path.join(desktopRoot, relativePath))
      )
    ).toEqual([]);
  });

  it("packages the network helper without installing it through Chromium sandbox hooks", () => {
    const builder = readFileSync(
      path.join(desktopRoot, "electron-builder.yml"),
      "utf8"
    );

    expect(builder).toContain(
      "native-build/linux/${arch}/paseo-network-helper"
    );
    expect(builder).toContain("network-helper/paseo-network-helper");
    const sandboxInstaller = readFileSync(
      path.join(desktopRoot, "scripts/linux-sandbox/after-install.tpl"),
      "utf8"
    );
    expect(builder.match(/afterInstall: .+/gu)).toEqual([
      "afterInstall: scripts/linux-sandbox/after-install.tpl",
      "afterInstall: scripts/linux-sandbox/after-install.tpl",
    ]);
    expect(sandboxInstaller).toContain(
      "chown root:root '/opt/${sanitizedProductName}/chrome-sandbox'"
    );
    expect(sandboxInstaller).toContain(
      "chmod 4755 '/opt/${sanitizedProductName}/chrome-sandbox'"
    );
    expect(sandboxInstaller).not.toMatch(
      /paseo-network-helper|network-helper/u
    );
    expect(builder).not.toMatch(/^\s+- (?:iproute2?|iptables)$/mu);
  });

  it("stages source resources during build only and adds no npm install lifecycle", () => {
    const server = JSON.parse(
      readFileSync(path.join(desktopRoot, "../server/package.json"), "utf8")
    );
    expect(server.scripts["build:lib"]).toContain(
      "node scripts/stage-linux-helper.mjs"
    );
    expect(server.files).toContain("dist/server");
    for (const hook of ["preinstall", "install", "postinstall"]) {
      expect(server.scripts[hook]).toBeUndefined();
    }
    expect(Object.values(server.scripts).join("\n")).not.toMatch(
      /\bsudo\b|chmod\s+4755|chown\s+root/u
    );
  });
});
