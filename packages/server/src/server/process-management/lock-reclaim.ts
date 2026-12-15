import { promises as fs } from "node:fs";
import { join } from "node:path";
import { IdentitySchema } from "./store.js";
import { matches } from "./system.js";

const directory = process.argv[2];
if (!directory) throw new Error("Reclaimer requires a lock directory");
try {
  const owner = IdentitySchema.parse(
    JSON.parse(await fs.readFile(join(directory, "owner.json"), "utf8")),
  );
  if (!(await matches(owner))) await fs.rm(directory, { recursive: true, force: true });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  const stat = await fs.stat(directory).catch(() => null);
  if (stat && Date.now() - stat.mtimeMs > 10000)
    await fs.rm(directory, { recursive: true, force: true });
}
