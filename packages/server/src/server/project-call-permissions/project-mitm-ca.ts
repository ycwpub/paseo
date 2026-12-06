import { execFile } from "node:child_process";
import { createPrivateKey, generateKeyPair, randomUUID, sign } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import tls from "node:tls";
import { promisify } from "node:util";
import pLimit from "p-limit";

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
  expiresAt: number;
}

export class MitmLeafCache {
  private readonly entries = new Map<string, MitmLeafCertificate>();
  private readonly pending = new Map<string, Promise<MitmLeafCertificate>>();
  private readonly run = pLimit(2);

  constructor(
    private readonly signLeaf: (host: string) => Promise<MitmLeafCertificate>,
    private readonly options = {
      maxEntries: 512,
      maxPending: 64,
      renewalWindowMs: 24 * 60 * 60 * 1000,
      now: Date.now,
    },
  ) {}

  async get(host: string): Promise<MitmLeafCertificate> {
    const entry = this.entries.get(host);
    if (entry) {
      this.entries.delete(host);
      if (entry.expiresAt > this.options.now() + this.options.renewalWindowMs) {
        this.entries.set(host, entry);
        return entry;
      }
    }
    const pending = this.pending.get(host);
    if (pending) return pending;
    if (this.pending.size >= this.options.maxPending) {
      throw Object.assign(new Error("HTTPS inspection certificate queue is full"), {
        code: "HTTPS_CERTIFICATE_QUEUE_FULL",
      });
    }
    const result = this.run(() => this.signLeaf(host))
      .then((leaf) => {
        this.entries.set(host, leaf);
        if (this.entries.size > this.options.maxEntries) {
          this.entries.delete(this.entries.keys().next().value!);
        }
        return leaf;
      })
      .finally(() => this.pending.delete(host));
    this.pending.set(host, result);
    return result;
  }
}

export function resolveHttpsInspectionCaCertificatePath(paseoHome: string): string {
  return path.resolve(paseoHome, MITM_CA_DIR, MITM_CA_CERT);
}

const MAC_SYSTEM_KEYCHAIN = "/Library/Keychains/System.keychain";
const MITM_CA_COMMON_NAME = "Paseo Project MITM CA";

/**
 * macOS 上 Go 二进制忽略 SSL_CERT_FILE 等环境变量，只信任系统钥匙串中的根证书。
 * 这里把 MITM CA 以「可信根」写入系统钥匙串，让 Go 客户端也能信任该 CA。
 *
 * 写入系统钥匙串需要管理员权限；失败时返回 false（Node/curl/git 仍通过环境变量
 * 注入信任，仅 Go 等钥匙串客户端无法覆盖）。非 macOS 平台直接返回 true。
 */
export async function installMitmCaToMacSystemKeychain(certPath: string): Promise<boolean> {
  if (process.platform !== "darwin") return true;
  try {
    await promisify(execFile)(
      "/usr/bin/security",
      ["find-certificate", "-c", MITM_CA_COMMON_NAME, "-a", MAC_SYSTEM_KEYCHAIN],
      {},
    );
    return true; // 已安装，跳过。
  } catch {
    // 未安装，继续添加。
  }
  try {
    await promisify(execFile)(
      "/usr/bin/security",
      ["add-trusted-cert", "-d", "-r", "trustRoot", "-k", MAC_SYSTEM_KEYCHAIN, certPath],
      {},
    );
    return true;
  } catch {
    return false;
  }
}

export function httpsInspectionCaEnvironment(
  trust?: HttpsInspectionTrustPaths,
): Record<string, string> {
  if (!trust) return {};
  return Object.fromEntries(CA_BUNDLE_ENV_KEYS.map((key) => [key, trust.bundlePath]));
}

async function readConfiguredRoots(configuredPath: string): Promise<string[]> {
  try {
    return (
      (await readFile(configuredPath, "utf8")).match(
        /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/gu,
      ) ?? []
    );
  } catch {
    // An unreadable optional bundle must not prevent the daemon from starting.
    return [];
  }
}

async function writeInspectionTrustBundle(bundlePath: string, certPem: string): Promise<void> {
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
      // LibreSSL selects the first same-subject issuer, even if its signing key differs.
      // Prefer this home's CA without discarding any existing trust roots.
      certPem,
      ...(getCACertificates?.("default") ?? tls.rootCertificates),
      ...(getCACertificates?.("system") ?? []),
      ...(await Promise.all([...configuredPaths].map(readConfiguredRoots))).flat(),
    ].map((pem) => pem.trim()),
  );
  const tempPath = `${bundlePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, `${[...roots].join("\n")}\n`, { mode: 0o600, flag: "wx" });
    await rename(tempPath, bundlePath);
  } finally {
    await rm(tempPath, { force: true });
  }
}

/**
 * 生成一个自签名根 CA，用于给代理动态签发「伪造的」目标主机叶子证书。
 * CA 必须持久化复用：daemon 重启后若换 CA，agent 已信任的旧 CA 会失效。
 */
export async function generateMitmCertificateAuthority(): Promise<MitmCertificateAuthority> {
  const keys = await promisify(generateKeyPair)("rsa", { modulusLength: 2048 });
  const publicKey = forge.pki.publicKeyFromPem(
    keys.publicKey.export({ format: "pem", type: "spki" }).toString(),
  );
  const cert = forge.pki.createCertificate();
  cert.publicKey = publicKey;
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
  await signCertificate(cert, keys.privateKey);
  return {
    keyPem: keys.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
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
  const cert = createLeafCertificate(caCert, keys.publicKey, host, isIpAddress);
  cert.sign(caKey, forge.md.sha256.create());
  return {
    keyPem: forge.pki.privateKeyToPem(keys.privateKey),
    certPem: forge.pki.certificateToPem(cert),
    expiresAt: cert.validity.notAfter.getTime(),
  };
}

export function createAsyncMitmLeafSigner(ca: MitmCertificateAuthority) {
  const generate = promisify(generateKeyPair);
  let caKey: ReturnType<typeof createPrivateKey> | undefined;
  let caCert: ReturnType<typeof forge.pki.certificateFromPem> | undefined;
  return async (host: string, isIpAddress: boolean): Promise<MitmLeafCertificate> => {
    caKey ??= createPrivateKey(ca.keyPem);
    caCert ??= forge.pki.certificateFromPem(ca.certPem);
    const keys = await generate("rsa", { modulusLength: 2048 });
    const publicKey = forge.pki.publicKeyFromPem(
      keys.publicKey.export({ format: "pem", type: "spki" }).toString(),
    );
    const cert = createLeafCertificate(caCert, publicKey, host, isIpAddress);
    await signCertificate(cert, caKey);
    return {
      keyPem: keys.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
      certPem: forge.pki.certificateToPem(cert),
      expiresAt: cert.validity.notAfter.getTime(),
    };
  };
}

async function signCertificate(
  cert: ReturnType<typeof forge.pki.createCertificate>,
  key: ReturnType<typeof createPrivateKey>,
): Promise<void> {
  cert.signatureOid = cert.siginfo.algorithmOid = forge.pki.oids.sha256WithRSAEncryption!;
  // Forge assembles the certificate; Node signs its DER payload off the event loop.
  const sequence = forge.pki.certificateToAsn1(cert).value;
  if (!Array.isArray(sequence) || !sequence[0]) throw new Error("Missing certificate payload");
  cert.tbsCertificate = sequence[0];
  const der = Buffer.from(forge.asn1.toDer(cert.tbsCertificate).getBytes(), "latin1");
  cert.signature = (await promisify(sign)("sha256", der, key)).toString("latin1");
}

function createLeafCertificate(
  caCert: ReturnType<typeof forge.pki.certificateFromPem>,
  publicKey: ReturnType<typeof forge.pki.publicKeyFromPem>,
  host: string,
  isIpAddress: boolean,
) {
  const cert = forge.pki.createCertificate();
  cert.publicKey = publicKey;
  // RFC 5280 serials must be positive. A 16-byte random value has a ~50% chance
  // of having the high bit of its first byte set, which node-forge encodes as a
  // negative DER INTEGER that Go's crypto/x509 rejects. Clear that bit so the
  // serial is always non-negative.
  const serialBytes = forge.random.getBytesSync(16);
  cert.serialNumber = forge.util.bytesToHex(
    String.fromCharCode(serialBytes.charCodeAt(0) & 0x7f) + serialBytes.slice(1),
  );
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
  return cert;
}

/**
 * 加载或创建持久化的 MITM 根 CA。私钥与证书分开存储（私钥 0600），
 * 证书单独落盘为 agent 可信任的 PEM 文件。
 */
const pendingAuthorities = new Map<string, Promise<LoadedMitmCertificateAuthority>>();

export function loadOrCreateMitmCa(paseoHome: string): Promise<LoadedMitmCertificateAuthority> {
  const home = path.resolve(paseoHome);
  const previous = pendingAuthorities.get(home) ?? Promise.resolve();
  const result = previous.catch(() => undefined).then(() => loadMitmCa(home));
  pendingAuthorities.set(home, result);
  void result
    .finally(() => {
      if (pendingAuthorities.get(home) === result) pendingAuthorities.delete(home);
    })
    .catch(() => undefined);
  return result;
}

async function loadMitmCa(paseoHome: string): Promise<LoadedMitmCertificateAuthority> {
  const certPath = resolveHttpsInspectionCaCertificatePath(paseoHome);
  const dir = path.dirname(certPath);
  const keyPath = path.join(dir, MITM_CA_KEY);
  const bundlePath = path.join(dir, MITM_TRUST_BUNDLE);
  let ca: MitmCertificateAuthority | undefined;
  try {
    const certPem = await readFile(certPath, "utf8");
    const keyPem = await readFile(keyPath, "utf8");
    if (certPem && keyPem) ca = { keyPem, certPem };
  } catch {
    // 首次运行：走生成分支。
  }
  if (!ca) {
    ca = await generateMitmCertificateAuthority();
    await mkdir(dir, { recursive: true });
    const temporaryKey = `${keyPath}.${randomUUID()}.tmp`;
    const temporaryCert = `${certPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporaryKey, ca.keyPem, { mode: 0o600, flag: "wx" });
      await writeFile(temporaryCert, ca.certPem, { mode: 0o644, flag: "wx" });
      await rename(temporaryKey, keyPath);
      await rename(temporaryCert, certPath);
    } finally {
      await Promise.all([rm(temporaryKey, { force: true }), rm(temporaryCert, { force: true })]);
    }
  }
  await writeInspectionTrustBundle(bundlePath, ca.certPem);
  return { ca, certPath, bundlePath };
}
