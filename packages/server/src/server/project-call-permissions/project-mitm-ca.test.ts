import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { rootCertificates } from "node:tls";
import { expect, it, vi } from "vitest";
import {
  generateMitmCertificateAuthority,
  httpsInspectionCaEnvironment,
  loadOrCreateMitmCa,
} from "./project-mitm-ca.js";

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
