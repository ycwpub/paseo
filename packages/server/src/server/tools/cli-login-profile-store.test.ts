import { chmod, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBytedcliLoginProfile } from "@getpaseo/protocol/tools/cli-login-profiles";
import {
  saveCliLoginProfile,
  listCliLoginProfiles,
  runCliLoginProfile,
  deleteCliLoginProfile,
} from "./cli-login-profile-store.js";
import { writeBytedcliPending } from "./bytedcli-login-pending.js";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "paseo-login-store-"));
});
afterEach(async () => {
  await rm(home, { force: true, recursive: true });
});

describe("CLI profile store native dispatch", () => {
  it("persists and runs custom parsers with operation input, exposing only their summary", async () => {
    const { adapter: _, ...generic } = createBytedcliLoginProfile(process.execPath);
    const profile = {
      ...generic,
      id: "custom",
      statusArgs: [
        "-e",
        "console.log(JSON.stringify({logged_in: true, access_token: 'raw-private-token'})); console.error('private-stderr')",
      ],
      customAdapter: {
        name: "公司 CLI",
        code: `let input = ''; for await (const chunk of process.stdin) input += chunk;
const result = JSON.parse(input); const data = JSON.parse(result.stdout);
console.log(JSON.stringify({loginState: data.logged_in ? 'authenticated' : 'unauthenticated', summary: result.operation + ':' + result.exitCode + ':已登录'}));`,
      },
    };
    expect((await saveCliLoginProfile(home, profile)).profile).toEqual(profile);
    expect((await listCliLoginProfiles(home, "r")).profiles).toEqual([profile]);
    const result = await runCliLoginProfile(home, profile.id, "status");
    expect(result.result).toEqual({
      exitCode: 0,
      stdout: "status:0:已登录",
      stderr: "",
      error: null,
      loginState: "authenticated",
    });
    expect(JSON.stringify(result)).not.toContain("raw-private-token");
    expect(JSON.stringify(result)).not.toContain("private-stderr");
  });
  it("uses native authentication truth and canonical args while preserving generic execution", async () => {
    const command = join(home, "bytedcli");
    await writeFile(
      command,
      `#!${process.execPath}\nif (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(["--no-auto-upgrade","--json","auth","status"])) process.exit(3);\nconsole.log(JSON.stringify({status:"success",data:{authenticated:false,access_token:"secret-must-not-reach-rpc"}}));\n`,
    );
    await chmod(command, 0o700);
    const native = createBytedcliLoginProfile(command);
    const saved = await saveCliLoginProfile(home, { ...native, statusArgs: ["wrong"] });
    expect(saved.profile).toEqual(native);
    const generic = {
      ...native,
      id: "generic",
      adapter: undefined,
      command: process.execPath,
      statusArgs: ["-e", "console.log('generic')"],
    };
    expect((await saveCliLoginProfile(home, generic)).error).toBeNull();
    expect((await listCliLoginProfiles(home, "r")).profiles).toHaveLength(2);
    const result = await runCliLoginProfile(home, native.id, "status");
    expect(result.result).toMatchObject({ loginState: "unauthenticated", exitCode: 1, stderr: "" });
    expect(JSON.stringify(result)).not.toContain("secret-must-not-reach-rpc");
    expect((await runCliLoginProfile(home, "generic", "status")).result?.stdout.trim()).toBe(
      "generic",
    );
  });
  it.each([
    ["status", "unauthenticated", 1],
    ["login", "pending", 0],
    ["refresh", "authenticated", 0],
    ["credential", "unknown", 0],
  ] as const)(
    "passes %s output and exit code to the adapter",
    async (operation, loginState, exitCode) => {
      const { adapter: _, ...generic } = createBytedcliLoginProfile(process.execPath);
      const args = [
        "-e",
        `console.log('private stdout'); console.error('private stderr'); process.exit(${exitCode})`,
      ];
      const profile = {
        ...generic,
        statusArgs: args,
        loginArgs: args,
        refreshArgs: args,
        credentialArgs: args,
        customAdapter: {
          name: "Text CLI",
          code: `let input = ''; for await (const chunk of process.stdin) input += chunk;
const data = JSON.parse(input); if(data.operation !== '${operation}' || data.exitCode !== ${exitCode} || data.stdout.trim() !== 'private stdout' || data.stderr.trim() !== 'private stderr') process.exit(5);
console.log(JSON.stringify({loginState: '${loginState}', summary: '可读摘要'}));`,
        },
      };
      expect((await saveCliLoginProfile(home, profile)).error).toBeNull();
      expect((await runCliLoginProfile(home, profile.id, operation)).result).toEqual({
        exitCode,
        loginState,
        stdout: "可读摘要",
        stderr: "",
        error: null,
      });
    },
  );
  it.each([
    ["console.log('private invalid output')", "不是合法 JSON"],
    [
      "console.log(JSON.stringify({loginState:'bad',summary:'private summary'}))",
      "loginState 和 summary",
    ],
    ["console.log(JSON.stringify({loginState:'authenticated'}))", "loginState 和 summary"],
    ["console.error('private failure'); process.exit(2)", "执行失败"],
    ["console.log('x'.repeat(70 * 1024))", "输出超过限制"],
    ["while (true) {}", "执行超时"],
  ])("rejects parser failures without leaking raw output: %s", async (code, message) => {
    const { adapter: _, ...generic } = createBytedcliLoginProfile(process.execPath);
    const profile = {
      ...generic,
      statusArgs: ["-e", "console.log('private cli output')"],
      customAdapter: { name: "Parser", code },
    };
    await saveCliLoginProfile(home, profile);
    const response = await runCliLoginProfile(home, profile.id, "status");
    expect(response.result).toMatchObject({ stdout: "", stderr: "", exitCode: 0 });
    expect(response.result?.error).toContain(message);
    expect(response.result).not.toHaveProperty("loginState");
    expect(JSON.stringify(response)).not.toContain("private");
  });
  it("rejects mutually exclusive modes on save and on direct-file execution", async () => {
    const profile = {
      ...createBytedcliLoginProfile(),
      customAdapter: { name: "Parser", code: "process.exit(0)" },
    };
    expect((await saveCliLoginProfile(home, profile)).error).toBe(
      "同一 CLI 配置只能选择一个适配器。",
    );
    expect((await listCliLoginProfiles(home, "r")).profiles).toEqual([]);
    await writeFile(join(home, "cli-login-profiles.json"), JSON.stringify({ profiles: [profile] }));
    expect(await runCliLoginProfile(home, profile.id, "status")).toEqual({
      id: profile.id,
      operation: "status",
      result: null,
      error: "同一 CLI 配置只能选择一个适配器。",
    });
  });
  it("does not expose command spawn errors or arguments for a custom adapter", async () => {
    const { adapter: _, ...generic } = createBytedcliLoginProfile(join(home, "missing-cli"));
    const profile = {
      ...generic,
      statusArgs: ["private-credential"],
      customAdapter: { name: "Parser", code: "process.exit(0)" },
    };
    await saveCliLoginProfile(home, profile);
    const response = await runCliLoginProfile(home, profile.id, "status");
    expect(response.result).toMatchObject({
      exitCode: null,
      stdout: "",
      stderr: "",
      error: "CLI 命令无法执行或超时，请检查命令后重试。",
    });
    expect(JSON.stringify(response)).not.toContain("private-credential");
  });
  it("clears pending on deletion or changing the executable but retains it for a name edit", async () => {
    const native = createBytedcliLoginProfile();
    await saveCliLoginProfile(home, native);
    const storePending = () =>
      writeBytedcliPending(home, native.id, {
        command: native.command,
        token: "private",
        url: null,
        expiresAt: Date.now() + 10000,
      });
    await storePending();
    await saveCliLoginProfile(home, { ...native, name: "renamed" });
    expect(await readdir(join(home, "cli-login-pending"))).toHaveLength(1);
    await saveCliLoginProfile(home, { ...native, command: "/other/bytedcli" });
    expect(await readdir(join(home, "cli-login-pending"))).toEqual([]);
    await storePending();
    expect((await deleteCliLoginProfile(home, native.id)).error).toBeNull();
    expect(await readdir(join(home, "cli-login-pending"))).toEqual([]);
  });
});
