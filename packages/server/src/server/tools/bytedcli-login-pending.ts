import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

export interface BytedcliLoginPending {
  command: string;
  token: string;
  url: string | null;
  expiresAt: number;
}

function pendingPath(home: string, id: string) {
  return resolve(
    home,
    "cli-login-pending",
    `${createHash("sha256").update(id).digest("hex")}.json`,
  );
}

export async function removeBytedcliPending(home: string, id: string) {
  await rm(pendingPath(home, id), { force: true });
}

export async function readBytedcliPending(
  home: string,
  id: string,
  command: string,
  now: number,
): Promise<BytedcliLoginPending | null> {
  let raw: string;
  try {
    raw = await readFile(pendingPath(home, id), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let pending: BytedcliLoginPending | undefined;
  try {
    pending = JSON.parse(raw);
  } catch {
    /* An invalid or stale challenge must never be submitted. */
  }
  if (
    !pending ||
    pending.command !== command ||
    typeof pending.token !== "string" ||
    !pending.token ||
    pending.token.length > 65_536 ||
    !Number.isFinite(pending.expiresAt) ||
    pending.expiresAt <= now ||
    (pending.url !== null && typeof pending.url !== "string")
  ) {
    await removeBytedcliPending(home, id);
    return null;
  }
  return pending;
}

export async function writeBytedcliPending(
  home: string,
  id: string,
  pending: BytedcliLoginPending,
) {
  const path = pendingPath(home, id);
  const directory = resolve(path, "..");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(pending), { mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
