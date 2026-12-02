import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import tls, { rootCertificates } from "node:tls";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import {
  generateMitmCertificateAuthority,
  createAsyncMitmLeafSigner,
  httpsInspectionCaEnvironment,
  installMitmCaToMacSystemKeychain,
  loadOrCreateMitmCa,
  MitmLeafCache,
  signMitmLeafCertificate,
} from "./project-mitm-ca.js";

vi.mock("node:child_process", () => ({
  execFileSync: vi.fn(),
}));

const require = createRequire(import.meta.url);
const forge: typeof import("node-forge") = require("node-forge");

it.skipIf(process.platform !== "darwin")(
  "verifies both leaf signers with LibreSSL when a same-subject CA is already trusted",
  async () => {
    const home = mkdtempSync(path.join(tmpdir(), "paseo-ca-identity-"));
    const previousRoots = tls.getCACertificates("default");
    const staleCa = generateMitmCertificateAuthority();
    // Reproduce a persisted CA created before key identifiers were supported.
    const legacyCert = forge.pki.certificateFromPem(staleCa.certPem);
    legacyCert.setExtensions([
      { name: "basicConstraints", cA: true },
      { name: "keyUsage", keyCertSign: true, cRLSign: true, digitalSignature: true },
    ]);
    legacyCert.sign(forge.pki.privateKeyFromPem(staleCa.keyPem), forge.md.sha256.create());
    const legacyPem = forge.pki.certificateToPem(legacyCert);
    const { execFile } =
      await vi.importActual<typeof import("node:child_process")>("node:child_process");
    try {
      tls.setDefaultCACertificates([...previousRoots, legacyPem]);
      const trust = loadOrCreateMitmCa(home);
      const bundle = readFileSync(trust.bundlePath, "utf8");
      const fingerprints = (
        bundle.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/gu) ?? []
      ).map((pem) => new X509Certificate(pem).fingerprint256);
      expect(fingerprints).toContain(new X509Certificate(legacyPem).fingerprint256);
      expect(fingerprints).toContain(new X509Certificate(trust.ca.certPem).fingerprint256);
      const leaves = [
        signMitmLeafCertificate(trust.ca, "example.test", false),
        await createAsyncMitmLeafSigner(trust.ca)("example.test", false),
      ];
      for (const [index, leaf] of leaves.entries()) {
        const leafPath = path.join(home, `leaf-${index}.pem`);
        writeFileSync(leafPath, leaf.certPem);
        const result = await promisify(execFile)("/usr/bin/openssl", [
          "verify",
          "-CAfile",
          trust.bundlePath,
          leafPath,
        ]);
        expect(result.stdout).toContain(": OK");
      }
    } finally {
      tls.setDefaultCACertificates(previousRoots);
      rmSync(home, { recursive: true, force: true });
    }
  },
);

it("deduplicates signing, evicts idle hosts, and renews certificates before expiry", async () => {
  let now = 0;
  const sign = vi.fn(async (host: string) => ({
    keyPem: `key:${host}`,
    certPem: `cert:${host}`,
    expiresAt: now + 1000,
  }));
  const cache = new MitmLeafCache(sign, {
    maxEntries: 1,
    maxPending: 2,
    renewalWindowMs: 100,
    now: () => now,
  });
  await Promise.all([cache.get("one.test"), cache.get("one.test")]);
  expect(sign).toHaveBeenCalledTimes(1);
  now = 950;
  await cache.get("one.test");
  expect(sign).toHaveBeenCalledTimes(2);
  await cache.get("two.test");
  await cache.get("one.test");
  expect(sign.mock.calls.flat()).toEqual(["one.test", "one.test", "two.test", "one.test"]);
});

it("adds the proxy CA to the OpenSSL bundle while retaining existing trust roots", () => {
  const home = mkdtempSync(path.join(tmpdir(), "paseo-proxy-trust-"));
  const originalBundle = path.join(home, "original.pem");
  const requestsBundle = path.join(home, "requests.pem");
  try {
    const original = generateMitmCertificateAuthority().certPem;
    const requestsRoot = generateMitmCertificateAuthority().certPem;
    writeFileSync(originalBundle, original);
    writeFileSync(requestsBundle, requestsRoot);
    vi.stubEnv("SSL_CERT_FILE", originalBundle);
    vi.stubEnv("REQUESTS_CA_BUNDLE", requestsBundle);
    const proxy = loadOrCreateMitmCa(path.join(home, "proxy"));
    const env = httpsInspectionCaEnvironment(proxy);
    expect(env.SSL_CERT_FILE).toBe(proxy.bundlePath);
    expect(env.NODE_EXTRA_CA_CERTS).toBe(proxy.bundlePath);
    expect(env.REQUESTS_CA_BUNDLE).toBe(proxy.bundlePath);
    expect(env.CURL_CA_BUNDLE).toBe(proxy.bundlePath);
    expect(env.GIT_SSL_CAINFO).toBe(proxy.bundlePath);
    const bundle = readFileSync(env.SSL_CERT_FILE!, "utf8");
    const fingerprints = (
      bundle.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/gu) ?? []
    ).map((pem) => new X509Certificate(pem).fingerprint256);
    expect(fingerprints).toContain(new X509Certificate(proxy.ca.certPem).fingerprint256);
    expect(fingerprints).toContain(new X509Certificate(original).fingerprint256);
    expect(fingerprints).toContain(new X509Certificate(requestsRoot).fingerprint256);
    expect(fingerprints).toContain(new X509Certificate(rootCertificates[0]!).fingerprint256);
    expect(bundle).not.toContain("PRIVATE KEY");
    expect(readFileSync(originalBundle, "utf8")).toBe(original);
    expect(httpsInspectionCaEnvironment()).toEqual({});
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("signs leaf certificates with non-negative serial numbers", () => {
  const ca = generateMitmCertificateAuthority();
  for (let i = 0; i < 100; i++) {
    const leaf = signMitmLeafCertificate(ca, `host-${i}.test`, false);
    const parsed = forge.pki.certificateFromPem(leaf.certPem);
    const firstByte = parseInt(parsed.serialNumber.slice(0, 2), 16);
    expect(firstByte).toBeLessThan(0x80);
  }
});

it("installs the MITM CA to the macOS system keychain when absent", () => {
  const mocked = vi.mocked(execFileSync);
  mocked.mockReset();
  // find-certificate throws (not yet installed)
  mocked.mockImplementationOnce(() => {
    throw new Error("not found");
  });
  // add-trusted-cert succeeds
  mocked.mockReturnValueOnce(Buffer.from(""));

  expect(installMitmCaToMacSystemKeychain("/tmp/ca.pem")).toBe(true);
  expect(mocked).toHaveBeenCalledTimes(2);
  expect(mocked).toHaveBeenNthCalledWith(
    2,
    "/usr/bin/security",
    [
      "add-trusted-cert",
      "-d",
      "-r",
      "trustRoot",
      "-k",
      "/Library/Keychains/System.keychain",
      "/tmp/ca.pem",
    ],
    { stdio: "ignore" },
  );
});

it("skips keychain install when the CA is already trusted", () => {
  const mocked = vi.mocked(execFileSync);
  mocked.mockReset();
  mocked.mockReturnValueOnce(Buffer.from("")); // find-certificate succeeds

  expect(installMitmCaToMacSystemKeychain("/tmp/ca.pem")).toBe(true);
  expect(mocked).toHaveBeenCalledTimes(1);
});
