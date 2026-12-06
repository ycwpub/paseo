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

test("launch credentials are independently issued, bound to agent and daemon home, and use a private key", async () => {
  const token = await issueAgentLocalIdentityCredential(home, "agent-one");
  const next = await issueAgentLocalIdentityCredential(home, "agent-one");
  expect(next).not.toBe(token);
  for (const agentIdentityCredential of [token, next]) {
    await expect(
      validateAgentLocalIdentityCredential({
        paseoHome: home,
        agentId: "agent-one",
        agentIdentityCredential,
      }),
    ).resolves.toBeUndefined();
  }
  const keyFile = path.join(home, "agent-local-identity", "signing-key");
  const key = readFileSync(keyFile);
  expect(key).toHaveLength(32);
  expect(token).not.toContain(key.toString("base64url"));
  if (process.platform !== "win32") {
    expect(statSync(keyFile).mode & 0o777).toBe(0o600);
    expect(statSync(path.dirname(keyFile)).mode & 0o777).toBe(0o700);
  }
  await expect(
    validateAgentLocalIdentityCredential({
      paseoHome: home,
      agentId: "agent-two",
      agentIdentityCredential: token,
    }),
  ).rejects.toThrow("identity credential");
  const otherHome = path.join(home, "other");
  await issueAgentLocalIdentityCredential(otherHome, "agent-one");
  await expect(
    validateAgentLocalIdentityCredential({
      paseoHome: otherHome,
      agentId: "agent-one",
      agentIdentityCredential: token,
    }),
  ).rejects.toThrow("identity credential");
});

test("missing, malformed, payload-forged and signature-forged credentials fail without echoing them", async () => {
  const token = await issueAgentLocalIdentityCredential(home, "agent-one");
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
    await expect(
      validateAgentLocalIdentityCredential({
        paseoHome: home,
        agentId:
          agentIdentityCredential === `${prefix}.${forgedPayload}.${signature}`
            ? "agent-two"
            : "agent-one",
        agentIdentityCredential,
      }),
    ).rejects.toThrow("Agent local identity credential is missing or invalid");
  }
});

test("validation never initializes credentials in a user-selected home", async () => {
  const unconfigured = path.join(home, "unconfigured");
  await expect(
    validateAgentLocalIdentityCredential({
      paseoHome: unconfigured,
      agentId: "agent-one",
      agentIdentityCredential: "agent_v1.e30." + "A".repeat(43),
    }),
  ).rejects.toThrow("identity credential");
  expect(existsSync(unconfigured)).toBe(false);
});

test("concurrent launches publish one complete signing key for every issued credential", async () => {
  const tokens = await Promise.all(
    Array.from({ length: 12 }, (_, index) =>
      issueAgentLocalIdentityCredential(home, `agent-${index}`),
    ),
  );
  await Promise.all(
    tokens.map((agentIdentityCredential, index) =>
      validateAgentLocalIdentityCredential({
        paseoHome: home,
        agentId: `agent-${index}`,
        agentIdentityCredential,
      }),
    ),
  );
  expect(new Set(tokens).size).toBe(12);
  expect(readFileSync(path.join(home, "agent-local-identity", "signing-key"))).toHaveLength(32);
});
