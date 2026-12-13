import { constants, type BigIntStats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { ArchiveError } from "./archive-access.js";

const MAX_ATTACHMENT_BYTES = 32 * 1024 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

function identity(stats: BigIntStats): string {
  return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`;
}

interface AttachmentBytes {
  data: Buffer;
  identity: string;
}

export async function readAttachmentFile(
  file: string,
  expectedIdentity?: string,
): Promise<AttachmentBytes> {
  try {
    const before = await lstat(file, { bigint: true });
    if (!before.isFile()) throw new ArchiveError("conflict", "Attachment must be a regular file");
    if (before.size > BigInt(MAX_ATTACHMENT_BYTES))
      throw new ArchiveError("conflict", "Attachment exceeds 32 MiB");
    const sealed = identity(before);
    if (expectedIdentity !== undefined && sealed !== expectedIdentity)
      throw new ArchiveError("conflict", "Attachment changed during publication");
    const handle = await open(file, OPEN_FLAGS);
    try {
      const opened = await handle.stat({ bigint: true });
      if (!opened.isFile() || identity(opened) !== sealed)
        throw new ArchiveError("conflict", "Attachment changed before reading");
      // Allocate only the validated size; growth cannot extend the read budget.
      const data = Buffer.alloc(Number(before.size));
      let offset = 0;
      while (offset < data.length) {
        const length = Math.min(READ_CHUNK_BYTES, data.length - offset);
        const { bytesRead } = await handle.read(data, offset, length, offset);
        if (!bytesRead) throw new ArchiveError("conflict", "Attachment changed during reading");
        offset += bytesRead;
      }
      const after = await handle.stat({ bigint: true });
      const current = await lstat(file, { bigint: true });
      if (!current.isFile() || identity(after) !== sealed || identity(current) !== sealed)
        throw new ArchiveError("conflict", "Attachment changed during reading");
      return { data, identity: sealed };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ELOOP" || error.code === "ENOENT" || error.code === "ENOTDIR")
    )
      throw new ArchiveError("conflict", "Attachment changed or is unavailable");
    throw error;
  }
}
