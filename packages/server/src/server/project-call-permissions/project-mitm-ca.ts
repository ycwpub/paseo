import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import tls from "node:tls";

const require = createRequire(import.meta.url);
const forge: typeof import("node-forge") = require("node-forge");

const TEN_YEARS_MS = 10 * 365 * 24 * 60 * 60 * 1000;
const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;

const MITM_CA_DIR = "project-mitm-ca";
const MITM_CA_CERT = "ca.pem";
const MITM_CA_KEY = "ca-key.pem";
const MITM_TRUST_BUNDLE = "ca-bundle.pem";
const CA_BUNDLE_ENV_KEYS = [
  "NODE_EXTRA_CA_CERTS",
  "CURL_CA_BUNDLE",
  "GIT_SSL_CAINFO",
  "SSL_CERT_FILE",
  "REQUESTS_CA_BUNDLE",
] as const;

export interface MitmCertificateAuthority {
  keyPem: string;
  certPem: string;
}

export interface HttpsInspectionTrustPaths {
  /** 供 agent 信任的 CA 证书 PEM 路径（不含私钥）。 */
  certPath: string;
  /** 公共和 Host 配置的信任根，以及 Paseo 的代理 CA。 */
  bundlePath: string;
}

export interface LoadedMitmCertificateAuthority extends HttpsInspectionTrustPaths {
  ca: MitmCertificateAuthority;
}

export interface MitmLeafCertificate {
  keyPem: string;
  certPem: string;
}

export function resolveHttpsInspectionCaCertificatePath(paseoHome: string): string {
  return path.resolve(paseoHome, MITM_CA_DIR, MITM_CA_CERT);
}

export function httpsInspectionCaEnvironment(
  trust?: HttpsInspectionTrustPaths,
): Record<string, string> {
  if (!trust) return {};
  return Object.fromEntries(CA_BUNDLE_ENV_KEYS.map((key) => [key, trust.bundlePath]));
}

function readConfiguredRoots(configuredPath: string): string[] {
  try {
    return (
      readFileSync(configuredPath, "utf8").match(
        /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/gu,
      ) ?? []
    );
  } catch {
    // An unreadable optional bundle must not prevent the daemon from starting.
    return [];
  }
}

function writeInspectionTrustBundle(bundlePath: string, certPem: string): void {
  // The supported desktop runtime exposes this API; older Node versions only expose bundled roots.
  const { getCACertificates } = tls as typeof tls & {
    getCACertificates?: (type: "default" | "system") => readonly string[];
  };
  const configuredPaths = new Set(
    CA_BUNDLE_ENV_KEYS.flatMap((key) => {
      const configured = process.env[key];
      if (!configured) return [];
      const resolved = path.resolve(configured);
      return resolved === bundlePath ? [] : [resolved];
    }),
  );
  const roots = new Set(
    [
      ...(getCACertificates?.("default") ?? tls.rootCertificates),
      ...(getCACertificates?.("system") ?? []),
      ...[...configuredPaths].flatMap(readConfiguredRoots),
      certPem,
    ].map((pem) => pem.trim()),
  );
  const tempPath = `${bundlePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tempPath, `${[...roots].join("\n")}\n`, { mode: 0o600, flag: "wx" });
    renameSync(tempPath, bundlePath);
  } finally {
    rmSync(tempPath, { force: true });
  }
}

/**
 * 生成一个自签名根 CA，用于给代理动态签发「伪造的」目标主机叶子证书。
 * CA 必须持久化复用：daemon 重启后若换 CA，agent 已信任的旧 CA 会失效。
 */
export function generateMitmCertificateAuthority(): MitmCertificateAuthority {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = "01";
  const now = new Date();
  cert.validity.notBefore = now;
  cert.validity.notAfter = new Date(now.getTime() + TEN_YEARS_MS);
  const attrs = [
    { name: "commonName", value: "Paseo Project MITM CA" },
    { name: "organizationName", value: "Paseo" },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: "basicConstraints", cA: true },
    { name: "keyUsage", keyCertSign: true, cRLSign: true, digitalSignature: true },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return {
    keyPem: forge.pki.privateKeyToPem(keys.privateKey),
    certPem: forge.pki.certificateToPem(cert),
  };
}

/**
 * 用根 CA 为某个目标主机签发叶子证书。host 为域名时用 DNS SAN，为 IP 时用 IP SAN。
 */
export function signMitmLeafCertificate(
  ca: MitmCertificateAuthority,
  host: string,
  isIpAddress: boolean,
): MitmLeafCertificate {
  const caKey = forge.pki.privateKeyFromPem(ca.keyPem);
  const caCert = forge.pki.certificateFromPem(ca.certPem);
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = forge.util.bytesToHex(forge.random.getBytesSync(16));
  const now = new Date();
  cert.validity.notBefore = new Date(now.getTime() - 60 * 60 * 1000);
  cert.validity.notAfter = new Date(now.getTime() + ONE_YEAR_MS);
  cert.setSubject([{ name: "commonName", value: host }]);
  cert.setIssuer(caCert.subject.attributes);
  cert.setExtensions([
    { name: "basicConstraints", cA: false },
    { name: "keyUsage", digitalSignature: true, keyEncipherment: true },
    { name: "extKeyUsage", serverAuth: true },
    {
      name: "subjectAltName",
      altNames: isIpAddress ? [{ type: 7, ip: host }] : [{ type: 2, value: host }],
    },
  ]);
  cert.sign(caKey, forge.md.sha256.create());
  return {
    keyPem: forge.pki.privateKeyToPem(keys.privateKey),
    certPem: forge.pki.certificateToPem(cert),
  };
}

/**
 * 加载或创建持久化的 MITM 根 CA。私钥与证书分开存储（私钥 0600），
 * 证书单独落盘为 agent 可信任的 PEM 文件。
 */
export function loadOrCreateMitmCa(paseoHome: string): LoadedMitmCertificateAuthority {
  const certPath = resolveHttpsInspectionCaCertificatePath(paseoHome);
  const dir = path.dirname(certPath);
  const keyPath = path.join(dir, MITM_CA_KEY);
  const bundlePath = path.join(dir, MITM_TRUST_BUNDLE);
  let ca: MitmCertificateAuthority | undefined;
  try {
    const certPem = readFileSync(certPath, "utf8");
    const keyPem = readFileSync(keyPath, "utf8");
    if (certPem && keyPem) ca = { keyPem, certPem };
  } catch {
    // 首次运行：走生成分支。
  }
  if (!ca) {
    ca = generateMitmCertificateAuthority();
    mkdirSync(dir, { recursive: true });
    writeFileSync(keyPath, ca.keyPem, { mode: 0o600 });
    writeFileSync(certPath, ca.certPem, { mode: 0o644 });
  }
  writeInspectionTrustBundle(bundlePath, ca.certPem);
  return { ca, certPath, bundlePath };
}
