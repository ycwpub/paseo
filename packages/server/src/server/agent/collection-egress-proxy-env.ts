/**
 * Environment variables injected by Paseo for the Project collection egress proxy
 * (`externalProxy.enabled` off) and its HTTPS inspection CA bundle.
 */
const COLLECTION_EGRESS_PROXY_ENV_KEYS: ReadonlySet<string> = new Set([
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "NO_PROXY",
  "no_proxy",
  "NODE_USE_ENV_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "CURL_CA_BUNDLE",
  "GIT_SSL_CAINFO",
  "SSL_CERT_FILE",
  "REQUESTS_CA_BUNDLE",
]);

/** Removes collection proxy variables without mutating the input environment. */
export function stripCollectionEgressProxyEnvironment(
  env: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => !COLLECTION_EGRESS_PROXY_ENV_KEYS.has(key)),
  );
}
