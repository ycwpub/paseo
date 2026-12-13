import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { open, constants } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { OPAQUE_SUITE, type OpaqueLibraryPort } from "../execution-mesh/password-pake.js";
import { ExtensionDigestSchema } from "@getpaseo/protocol/extension-compatibility";

export const PasswordPakeConfigSchema = z.strictObject({
  executable: z.string().refine(path.isAbsolute),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  hubId: z.string().min(1).max(256),
  pin: ExtensionDigestSchema,
  credentials: z.record(
    z.string(),
    z.strictObject({
      principal: z.literal("owner"),
      revision: z.number().int().positive(),
      record: z.string().min(4).max(32768),
      keys: z.string().min(4).max(32768),
    }),
  ),
});
export async function daemonPasswordPake(env: NodeJS.ProcessEnv) {
  if (!env.PASEO_PERSONA_PAKE_CONFIG_JSON) return undefined;
  const config = PasswordPakeConfigSchema.parse(JSON.parse(env.PASEO_PERSONA_PAKE_CONFIG_JSON));
  const verify = async () => {
    const file = await open(config.executable, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        stat.size > 32 * 1024 * 1024 ||
        createHash("sha256")
          .update(await file.readFile())
          .digest("hex") !== config.sha256
      )
        throw new Error("Pinned PAKE executable changed");
    } finally {
      await file.close();
    }
  };
  const call = async (input: unknown): Promise<unknown> => {
    await verify();
    return new Promise((resolve, reject) => {
      const child = spawn(config.executable, [], {
        stdio: ["pipe", "pipe", "ignore"],
        env: {},
        windowsHide: true,
      });
      let output = "",
        settled = false;
      const fail = () => {
        if (settled) return;
        settled = true;
        child.kill("SIGKILL");
        clearTimeout(timer);
        reject(new Error("Pinned PAKE exchange failed"));
      };
      const timer = setTimeout(fail, 10000);
      child.on("error", fail);
      child.stdin.on("error", fail);
      child.stdout.on("data", (data) => {
        output += data.toString();
        if (Buffer.byteLength(output) > 65536) fail();
      });
      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          if (code !== 0) throw new Error();
          resolve(JSON.parse(output));
        } catch {
          reject(new Error("Pinned PAKE exchange failed"));
        }
      });
      child.stdin.end(JSON.stringify(input));
    });
  };
  z.strictObject({
    library: z.literal("github.com/bytemare/opaque@v0.18.0"),
    suite: z.literal(OPAQUE_SUITE),
  }).parse(await call({ operation: "info" }));
  const port: OpaqueLibraryPort = {
    library: "github.com/bytemare/opaque@v0.18.0",
    suite: OPAQUE_SUITE,
    async begin(input) {
      return z
        .strictObject({ message: z.string(), state: z.string() })
        .parse(await call({ operation: "begin", ...input }));
    },
    async finish(input) {
      return z.boolean().parse(await call({ operation: "finish", ...input }));
    },
  };
  return {
    hubId: config.hubId,
    pin: config.pin,
    port,
    resolve: (id: string) =>
      Object.hasOwn(config.credentials, id) ? structuredClone(config.credentials[id]) : undefined,
  };
}
