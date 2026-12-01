import { describe, expect, it } from "vitest";
import {
  canonicalProjectHttpHost,
  projectHttpDenyHostAliases,
  projectHttpUnreservedPath,
} from "./project-http-url-identity.js";

describe("HTTP URL identity", () => {
  it.each([
    [" API.EXAMPLE.COM ", "api.example.com"],
    ["example.com.", "example.com"],
    ["bücher.example", "xn--bcher-kva.example"],
    ["[2001:0db8:0:0::1]", "[2001:db8::1]"],
    ["[::ffff:8.8.8.8]", "[::ffff:808:808]"],
    ["8.8.8.8", "8.8.8.8"],
  ])("canonicalizes %s without changing the IP family", (input, expected) => {
    expect(canonicalProjectHttpHost(input)).toBe(expected);
  });

  it.each([
    "",
    ".",
    "example.com:80",
    "https://example.com",
    "a/b",
    "a?b",
    "a#b",
    "user@example.com",
    "a\\b",
    "a b",
    "%65xample.com",
    "::1",
    "[::1]:80",
  ])("rejects non-host input %s", (input) => {
    expect(canonicalProjectHttpHost(input)).toBeNull();
  });

  it("provides only IPv4 mapped aliases for restrictive matching", () => {
    expect(projectHttpDenyHostAliases("8.8.8.8")).toEqual(["8.8.8.8", "[::ffff:808:808]"]);
    expect(projectHttpDenyHostAliases("[::ffff:808:808]")).toEqual(["[::ffff:808:808]", "8.8.8.8"]);
    for (const host of ["example.com", "[2001:db8::1]", "[::808:808]", "[64:ff9b::808:808]"]) {
      expect(projectHttpDenyHostAliases(host)).toEqual([host]);
    }
  });

  it.each(["*.", "＊", "＊.", "example.com..", "example.com。.", "example.com。。"])(
    "refuses wildcard-producing or unstable host %s",
    (host) => {
      expect(canonicalProjectHttpHost(host)).toBeNull();
    },
  );

  it("is stable for valid canonical output and preserves only an explicit wildcard", () => {
    for (const input of [
      "example.com.",
      "example.com。",
      "bücher.example",
      "[::ffff:8.8.8.8]",
      "*",
    ]) {
      const canonical = canonicalProjectHttpHost(input);
      expect(canonical).not.toBeNull();
      expect(canonicalProjectHttpHost(canonical!)).toBe(canonical);
    }
    expect(canonicalProjectHttpHost("*")).toBe("*");
  });

  it("decodes only unreserved ASCII once, retaining reserved and UTF-8 escapes", () => {
    expect(projectHttpUnreservedPath("/%61dmin/%7Euser/a%2eb/%2D%5F%30")).toBe(
      "/admin/~user/a.b/-_0",
    );
    const reserved = "/%2F%5c%3B%3f%23%25/%E4%B8%AD/%2561/%zz";
    expect(projectHttpUnreservedPath(reserved)).toBe(reserved);
  });
});
