import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  issueAgentLocalIdentityCredential,
  validateAgentLocalIdentityCredential,
} from "./agent-local-identity.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "agent-identity-proof-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

test("launch credentials are independently issued, bound to agent and daemon home, and use a private key", () => {
  const token = issueAgentLocalIdentityCredential(home, "agent-one");
  const next = issueAgentLocalIdentityCredential(home, "agent-one");
  expect(next).not.toBe(token);
  for (const agentIdentityCredential of [token, next]) {
    expect(() =>
      validateAgentLocalIdentityCredential({
        paseoHome: home,
        agentId: "agent-one",
        agentIdentityCredential,
      }),
    ).not.toThrow();
  }
  const keyFile = path.join(home, "agent-local-identity", "signing-key");
  const key = readFileSync(keyFile);
  expect(key).toHaveLength(32);
  expect(token).not.toContain(key.toString("base64url"));
  if (process.platform !== "win32") {
    expect(statSync(keyFile).mode & 0o777).toBe(0o600);
    expect(statSync(path.dirname(keyFile)).mode & 0o777).toBe(0o700);
  }
  expect(() =>
    validateAgentLocalIdentityCredential({
      paseoHome: home,
      agentId: "agent-two",
      agentIdentityCredential: token,
    }),
  ).toThrow("identity credential");
  const otherHome = path.join(home, "other");
  issueAgentLocalIdentityCredential(otherHome, "agent-one");
  expect(() =>
    validateAgentLocalIdentityCredential({
      paseoHome: otherHome,
      agentId: "agent-one",
      agentIdentityCredential: token,
    }),
  ).toThrow("identity credential");
});

test("missing, malformed, payload-forged and signature-forged credentials fail without echoing them", () => {
  const token = issueAgentLocalIdentityCredential(home, "agent-one");
  const [prefix, payload, signature] = token.split(".");
  const forgedPayload = Buffer.from(
    JSON.stringify({
      ...JSON.parse(Buffer.from(payload!, "base64url").toString("utf8")),
      agentId: "agent-two",
    }),
  ).toString("base64url");
  const forgedSignature = `${signature![0] === "A" ? "B" : "A"}${signature!.slice(1)}`;
  for (const agentIdentityCredential of [
    undefined,
    "",
    "secret-bearer-proof",
    "x".repeat(2049),
    `${prefix}.${forgedPayload}.${signature}`,
    `${prefix}.${payload}.${forgedSignature}`,
  ]) {
    expect(() =>
      validateAgentLocalIdentityCredential({
        paseoHome: home,
        agentId:
          agentIdentityCredential === `${prefix}.${forgedPayload}.${signature}`
            ? "agent-two"
            : "agent-one",
        agentIdentityCredential,
      }),
    ).toThrow("Agent local identity credential is missing or invalid");
  }
});

test("validation never initializes credentials in a user-selected home", () => {
  const unconfigured = path.join(home, "unconfigured");
  expect(() =>
    validateAgentLocalIdentityCredential({
      paseoHome: unconfigured,
      agentId: "agent-one",
      agentIdentityCredential: "agent_v1.e30." + "A".repeat(43),
    }),
  ).toThrow("identity credential");
  expect(existsSync(unconfigured)).toBe(false);
});
