import { describe, expect, it } from "vitest";
import { parseProjectProxyConnectTarget } from "./project-egress-proxy-policy.js";
import {
  parseProjectProxyRequestTarget,
  validateProjectProxyHost,
} from "./project-proxy-request-target.js";

describe("canonical proxy request targets", () => {
  it.each([
    ["BÜCHER.example:443", "xn--bcher-kva.example", "xn--bcher-kva.example"],
    ["[2001:0db8:0:0::1]:443", "2001:db8::1", "[2001:db8::1]"],
    ["0x08080808:443", "8.8.8.8", "8.8.8.8"],
  ])("uses one host identity for %s", (input, hostname, authority) => {
    expect(parseProjectProxyConnectTarget(input)).toMatchObject({
      hostname,
      authority,
      port: 443,
      authorizationUrl: `https://${authority}/`,
    });
  });

  it.each(["a\\b:443", "example.test%2f:443", " example.test:443", "[example.test]:443"])(
    "rejects malformed CONNECT %s",
    (target) => expect(() => parseProjectProxyConnectTarget(target)).toThrow(),
  );

  it("keeps signed path and query spelling without decoding data", () => {
    const raw = "https://EXAMPLE.test:443/v1/a%20b/%E4%B8%AD/%25value?sig=a%2Fb%252F&x=+";
    const result = parseProjectProxyRequestTarget(raw, { enforcePath: true });
    expect(result.rawTarget).toBe(raw);
    expect(result.normalizedTarget).toBe("/v1/a%20b/%E4%B8%AD/%25value?sig=a%2Fb%252F&x=+");
    expect(result.url.toString()).toBe(`https://example.test${result.normalizedTarget}`);
  });

  it("preserves an empty query marker for signed targets", () => {
    expect(parseProjectProxyRequestTarget("https://example.test/v1?").normalizedTarget).toBe(
      "/v1?",
    );
  });

  it.each([
    "/v1/../admin",
    "/v1/%2e%2e/admin",
    "/v1\\admin",
    "/v1/a%2fb",
    "/v1/a%5Cb",
    "/v1/a;b",
    "/v1/a%3bb",
    "/v1/%252fadmin",
    "/v1/%25%32%66admin",
    "/v1/%25%32%35%32%66admin",
    "/v1/%25252e%25252e/admin",
    "//admin",
    "///admin",
  ])("refuses ambiguous enforced path %s", (raw) => {
    expect(() =>
      parseProjectProxyRequestTarget(raw, {
        origin: "https://example.test",
        enforcePath: true,
      }),
    ).toThrow(expect.objectContaining({ status: 400, code: "PROJECT_PROXY_AMBIGUOUS_PATH" }));
    expect(parseProjectProxyRequestTarget(raw, { origin: "https://example.test" }).url.origin).toBe(
      "https://example.test",
    );
  });

  it.each(["/v1/%", "/v1/%fg", "/v1?q=%1", "/v1#fragment"])(
    "rejects invalid wire syntax %s even without enforcement",
    (raw) =>
      expect(() => parseProjectProxyRequestTarget(raw, { origin: "https://example.test" })).toThrow(
        expect.objectContaining({ status: 400 }),
      ),
  );

  it("treats double slash as an origin path and accepts an explicit default Host port", () => {
    const parsed = parseProjectProxyRequestTarget("//data/a%2eb", {
      origin: "https://example.test",
    });
    expect(parsed.url.origin).toBe("https://example.test");
    expect(parsed.normalizedTarget).toBe("//data/a%2eb");
    expect(() => validateProjectProxyHost(["EXAMPLE.test:443"], parsed)).not.toThrow();
    expect(() => validateProjectProxyHost(["example.test.:443"], parsed)).not.toThrow();
    expect(() => validateProjectProxyHost(["other.test"], parsed)).toThrow(
      expect.objectContaining({ status: 421 }),
    );
    expect(() => validateProjectProxyHost(["example.test", "example.test"], parsed)).toThrow(
      expect.objectContaining({ status: 400 }),
    );
  });

  it("compares compressed IPv6 without confusing authority brackets with an IP address", () => {
    const parsed = parseProjectProxyRequestTarget("https://[2001:db8::1]/v1");
    expect(parsed.hostname).toBe("2001:db8::1");
    expect(() => validateProjectProxyHost(["[2001:0db8:0:0::1]:443"], parsed)).not.toThrow();
    expect(() => validateProjectProxyHost(["[2001:db8::2]"], parsed)).toThrow();
  });
});
