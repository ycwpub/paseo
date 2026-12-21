import { describe, expect, it } from "vitest";
import { stripCollectionEgressProxyEnvironment } from "./collection-egress-proxy-env.js";

describe("stripCollectionEgressProxyEnvironment", () => {
  it("removes collection proxy and HTTPS inspection trust variables", () => {
    const env = {
      HTTP_PROXY: "http://paseo:token@127.0.0.1:12541",
      HTTPS_PROXY: "http://paseo:token@127.0.0.1:12541",
      ALL_PROXY: "http://paseo:token@127.0.0.1:12541",
      http_proxy: "http://paseo:token@127.0.0.1:12541",
      https_proxy: "http://paseo:token@127.0.0.1:12541",
      all_proxy: "http://paseo:token@127.0.0.1:12541",
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
      NODE_USE_ENV_PROXY: "1",
      NODE_EXTRA_CA_CERTS: "/tmp/paseo-ca.pem",
      CURL_CA_BUNDLE: "/tmp/paseo-ca.pem",
      GIT_SSL_CAINFO: "/tmp/paseo-ca.pem",
      SSL_CERT_FILE: "/tmp/paseo-ca.pem",
      REQUESTS_CA_BUNDLE: "/tmp/paseo-ca.pem",
      PATH: "/usr/bin",
      PASEO_WORKSPACE_ID: "workspace-a",
    };

    expect(stripCollectionEgressProxyEnvironment(env)).toEqual({
      PATH: "/usr/bin",
      PASEO_WORKSPACE_ID: "workspace-a",
    });
    expect(env.HTTPS_PROXY).toBe("http://paseo:token@127.0.0.1:12541");
  });
});
