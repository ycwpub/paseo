import { X509Certificate } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createDaemonCommand } from "./index.js";
import { inspectLocalHttpsTrust } from "./https-trust.js";

it("reports only the initialized Host's public CA and probes macOS trust without writing files", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "paseo-host-trust-"));
  const certPath = path.join(home, "project-mitm-ca", "ca.pem");
  try {
    expect(createDaemonCommand().commands.map((command) => command.name())).toContain(
      "https-trust",
    );
    expect(await inspectLocalHttpsTrust(home, "darwin")).toMatchObject({
      status: "not_initialized",
    });
    const certificate = (await import("node:tls")).rootCertificates[0]!;
    mkdirSync(path.dirname(certPath));
    writeFileSync(certPath, certificate);
    const result = await inspectLocalHttpsTrust(home, "darwin", async (file) => {
      expect(file).toBe(certPath);
      return "untrusted";
    });
    expect(result).toEqual({
      status: "untrusted",
      certPath,
      fingerprintSha256: new X509Certificate(certificate).fingerprint256,
    });
    expect(readFileSync(certPath, "utf8")).toBe(certificate);
    expect(await inspectLocalHttpsTrust(home, "win32")).toEqual({ status: "unsupported" });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it("reports the Linux Host CA and its trust status through the same command", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "paseo-linux-host-trust-"));
  try {
    expect(await inspectLocalHttpsTrust(home, "linux")).toEqual({ status: "not_initialized" });
    const certPath = path.join(home, "project-mitm-ca", "ca.pem");
    const certificate = (await import("node:tls")).rootCertificates[0]!;
    mkdirSync(path.dirname(certPath));
    writeFileSync(certPath, certificate);

    expect(
      await inspectLocalHttpsTrust(home, "linux", async (file) => {
        expect(file).toBe(certPath);
        return "untrusted";
      }),
    ).toEqual({
      status: "untrusted",
      certPath,
      fingerprintSha256: new X509Certificate(certificate).fingerprint256,
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
