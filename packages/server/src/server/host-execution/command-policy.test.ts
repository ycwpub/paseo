import { describe, expect, it } from "vitest";
import { classifyCommand, resolveShellIndirection, type CommandPolicy } from "./command-policy.js";
import { resolveExecutionDecision } from "./broker.js";

const policy: CommandPolicy = {
  version: 3,
  deny: [{ executable: "shred", classification: "write" }],
  rules: [
    { executable: "ls", classification: "read" },
    { executable: "cat", classification: "read" },
    { executable: "git", args: ["log"], classification: "read" },
    { executable: "git", args: ["status"], classification: "read" },
    { executable: "git", args: ["commit"], classification: "write" },
    { executable: "rm", classification: "write" },
  ],
};

const actor = { principal: "union:u1", unionId: "u1", openId: null };

describe("command classification", () => {
  it("classifies read and write rules, disambiguating by argument prefix", () => {
    expect(classifyCommand({ executable: "ls", args: [], policy })).toBe("read");
    expect(classifyCommand({ executable: "git", args: ["log"], policy })).toBe("read");
    expect(classifyCommand({ executable: "git", args: ["commit", "-m", "x"], policy })).toBe(
      "write",
    );
    expect(classifyCommand({ executable: "rm", args: ["-rf", "/tmp/x"], policy })).toBe("write");
  });

  it("gives deny rules precedence over read/write rules", () => {
    expect(classifyCommand({ executable: "shred", args: [], policy })).toBe("deny");
    const mixed: CommandPolicy = {
      version: 1,
      deny: [{ executable: "cat", classification: "write" }],
      rules: [{ executable: "cat", classification: "read" }],
    };
    expect(classifyCommand({ executable: "cat", args: [], policy: mixed })).toBe("deny");
  });

  it("escalates an unknown write-like command to write instead of read", () => {
    expect(classifyCommand({ executable: "mkdir", args: ["dir"], policy })).toBe("write");
  });

  it("classifies an unlisted command as unknown (not read)", () => {
    expect(classifyCommand({ executable: "unknown-cmd", args: [], policy })).toBe("unknown");
  });

  it("does not let a renamed executable bypass classification", () => {
    expect(classifyCommand({ executable: "/usr/local/bin/evil", args: [], policy })).toBe(
      "unknown",
    );
    expect(classifyCommand({ executable: "/tmp/rm", args: [], policy })).toBe("write");
  });

  it("resolves shell indirection and classifies the inner command", () => {
    expect(resolveShellIndirection("bash", ["-c", "rm -rf /"])).toEqual({
      executable: "rm",
      args: ["-rf", "/"],
    });
    expect(classifyCommand({ executable: "bash", args: ["-c", "rm -rf /"], policy })).toBe("write");
    expect(classifyCommand({ executable: "sh", args: ["-c", "cat file"], policy })).toBe("read");
    expect(classifyCommand({ executable: "bash", args: ["-c", "shred x"], policy })).toBe("deny");
    expect(classifyCommand({ executable: "bash", args: ["-c", "unknown-cmd"], policy })).toBe(
      "unknown",
    );
  });

  it("disambiguates inner read/write by argument prefix inside shell", () => {
    expect(classifyCommand({ executable: "bash", args: ["-c", "git log"], policy })).toBe("read");
    expect(classifyCommand({ executable: "bash", args: ["-c", "git commit -m x"], policy })).toBe(
      "write",
    );
    expect(classifyCommand({ executable: "sh", args: ["-c", "git status"], policy })).toBe("read");
  });

  it("applies deny rules with argument prefix inside shell", () => {
    const denyArgsPolicy: CommandPolicy = {
      version: 1,
      deny: [{ executable: "git", args: ["commit"], classification: "write" }],
      rules: [{ executable: "git", classification: "read" }],
    };
    expect(
      classifyCommand({
        executable: "bash",
        args: ["-c", "git commit -m x"],
        policy: denyArgsPolicy,
      }),
    ).toBe("deny");
    expect(
      classifyCommand({ executable: "bash", args: ["-c", "git log"], policy: denyArgsPolicy }),
    ).toBe("read");
  });

  it("handles quoting and repeated whitespace inside shell", () => {
    expect(resolveShellIndirection("bash", ["-c", "  rm   -rf  /tmp/x "])).toEqual({
      executable: "rm",
      args: ["-rf", "/tmp/x"],
    });
    expect(resolveShellIndirection("bash", ["-c", `git commit -m "hello world"`])).toEqual({
      executable: "git",
      args: ["commit", "-m", "hello world"],
    });
    expect(
      classifyCommand({ executable: "bash", args: ["-c", `git commit -m "hello world"`], policy }),
    ).toBe("write");
  });

  it("returns null for shell indirection with no inner command", () => {
    expect(resolveShellIndirection("bash", [])).toBeNull();
    expect(resolveShellIndirection("bash", ["-c"])).toBeNull();
    expect(resolveShellIndirection("bash", ["-c", "   "])).toBeNull();
  });

  it("does not treat a non-shell executable as shell indirection", () => {
    expect(resolveShellIndirection("git", ["-c", "rm"])).toBeNull();
  });

  it("rejects an invalid policy schema", () => {
    expect(() =>
      classifyCommand({
        executable: "ls",
        args: [],
        policy: { version: 0, deny: [], rules: [] },
      }),
    ).toThrow();
  });
});

describe("execution decision broker", () => {
  const request = (overrides: Partial<Parameters<typeof resolveExecutionDecision>[0]> = {}) => ({
    executable: "ls",
    args: [] as string[],
    policy,
    policyVersion: 3,
    actor,
    ...overrides,
  });

  it("maps read to machine, write to actor, and unknown to deny", () => {
    expect(resolveExecutionDecision(request({ executable: "ls" }))).toMatchObject({
      decision: "machine",
      class: "read",
    });
    expect(resolveExecutionDecision(request({ executable: "rm", args: ["x"] }))).toMatchObject({
      decision: "actor",
      class: "write",
    });
    expect(resolveExecutionDecision(request({ executable: "unknown-cmd" }))).toMatchObject({
      decision: "deny",
      class: "unknown",
    });
  });

  it("applies deny precedence in the decision", () => {
    expect(resolveExecutionDecision(request({ executable: "shred" }))).toMatchObject({
      decision: "deny",
      class: "deny",
    });
  });

  it("re-verifies the frozen policy revision and rejects mismatch", () => {
    expect(resolveExecutionDecision(request({ policyVersion: 2 }))).toMatchObject({
      decision: "deny",
      reason: "policy revision mismatch",
    });
  });

  it("re-verifies the frozen actor and rejects a missing principal", () => {
    expect(
      resolveExecutionDecision(request({ actor: { principal: "", unionId: null, openId: null } })),
    ).toMatchObject({ decision: "deny", reason: "missing actor principal" });
  });
});
