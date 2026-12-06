import { execFile } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { resolveHttpsInspectionCaCertificatePath } from "@getpaseo/server";
import type { Command } from "commander";
import type { CommandOptions, OutputSchema, SingleResult } from "../../output/index.js";
import { resolvePaseoHome } from "@getpaseo/server/daemon-control";

type NativeTrustStatus = "trusted" | "untrusted" | "check_failed";

interface LocalHttpsTrust {
  status: NativeTrustStatus | "unsupported" | "not_initialized";
  certPath?: string;
  fingerprintSha256?: string;
}

async function inspectMacTrust(certPath: string): Promise<NativeTrustStatus> {
  try {
    await promisify(execFile)(
      "/usr/bin/security",
      ["verify-cert", "-c", certPath, "-p", "ssl", "-l", "-L"],
      { timeout: 3_000 },
    );
    return "trusted";
  } catch (error) {
    const { stdout, stderr } = error as { stdout?: string; stderr?: string };
    return /CSSMERR_TP_NOT_TRUSTED/u.test(`${stdout}\n${stderr}`) ? "untrusted" : "check_failed";
  }
}

const LINUX_TRUST_PROBE = `
const { X509Certificate } = require("node:crypto");
const roots = require("node:tls").getCACertificates?.("system");
if (!roots?.length) process.exit(1);
const trusted = roots.some((pem) => new X509Certificate(pem).fingerprint256 === process.argv[1]);
process.stdout.write(trusted ? "trusted" : "untrusted");
`;

async function inspectLinuxTrust(fingerprintSha256: string): Promise<NativeTrustStatus> {
  // Node snapshots trust at process startup. Ignore the process-local CA
  // overrides so this check also works when invoked within a managed task.
  const env = { ...process.env };
  delete env.SSL_CERT_FILE;
  delete env.SSL_CERT_DIR;
  delete env.NODE_EXTRA_CA_CERTS;
  delete env.NODE_OPTIONS;
  try {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["-e", LINUX_TRUST_PROBE, "--", fingerprintSha256],
      { env, timeout: 3_000 },
    );
    return stdout === "trusted" || stdout === "untrusted" ? stdout : "check_failed";
  } catch {
    return "check_failed";
  }
}

export async function inspectLocalHttpsTrust(
  paseoHome: string,
  platform = process.platform,
  inspectTrust?: (certPath: string) => Promise<NativeTrustStatus>,
): Promise<LocalHttpsTrust> {
  if (platform !== "darwin" && platform !== "linux") return { status: "unsupported" };
  const certPath = resolveHttpsInspectionCaCertificatePath(paseoHome);
  const pem = await readFile(certPath, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!pem) return { status: "not_initialized" };
  const fingerprintSha256 = new X509Certificate(pem).fingerprint256;
  const probe = inspectTrust ?? (platform === "darwin" ? inspectMacTrust : undefined);
  const status = probe ? await probe(certPath) : await inspectLinuxTrust(fingerprintSha256);
  return { status, certPath, fingerprintSha256 };
}

const schema: OutputSchema<LocalHttpsTrust> = {
  idField: () => "https-trust",
  columns: [],
  renderHuman(result) {
    if (result.type !== "single") return "";
    const data = result.data;
    if (!data.certPath) {
      return data.status === "unsupported"
        ? "Local HTTPS proxy CA inspection is available on macOS and Linux."
        : "The local daemon has not initialized its HTTPS proxy CA.";
    }
    return [
      `${process.platform === "darwin" ? "macOS SSL" : "Linux system"} trust (${data.status}): ${data.certPath}`,
      `SHA-256: ${data.fingerprintSha256}`,
      "This checks the local account only. Managed tasks may use a different trust store.",
    ].join("\n");
  },
};

export async function runDaemonHttpsTrustCommand(
  options: CommandOptions & { home?: string },
  _command: Command,
): Promise<SingleResult<LocalHttpsTrust>> {
  return {
    type: "single",
    data: await inspectLocalHttpsTrust(
      resolvePaseoHome({ ...process.env, PASEO_HOME: options.home ?? process.env.PASEO_HOME }),
    ),
    schema,
  };
}
