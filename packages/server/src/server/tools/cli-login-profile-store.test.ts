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
