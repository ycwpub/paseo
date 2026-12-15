import { promises as fs } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { ServiceStore } from "./store.js";
import { writeJsonFileAtomic } from "../atomic-file.js";

const Position = z.object({
  offset: z.number().int().nonnegative(),
  pending: z.string(),
  inode: z.number(),
});
function completeUtf8Bytes(buffer: Buffer, bytesRead: number): number {
  let lead = bytesRead - 1;
  while (lead >= 0 && (buffer[lead] & 0xc0) === 0x80) lead--;
  if (lead < 0) return bytesRead;
  const byte = buffer[lead];
  let required = 1;
  if (byte >= 0xf0) required = 4;
  else if (byte >= 0xe0) required = 3;
  else if (byte >= 0xc0) required = 2;
  return bytesRead - lead < required ? lead : bytesRead;
}

export class DurableLogTransport {
  private positions: Record<string, z.infer<typeof Position>> = {};
  private constructor(
    private readonly store: ServiceStore,
    private readonly id: string,
  ) {}
  static async open(store: ServiceStore, id: string) {
    const transport = new DurableLogTransport(store, id);
    transport.positions = await fs
      .readFile(join(store.directory(id), "transport-cursors.json"), "utf8")
      .then(
        (text) => z.record(z.string(), Position).parse(JSON.parse(text)),
        (error) => {
          if (error.code === "ENOENT") return {};
          throw error;
        },
      );
    return transport;
  }
  async descriptors() {
    const stdout = await fs.open(
      join(this.store.directory(this.id), "transport.stdout.log"),
      "a",
      0o600,
    );
    const stderr = await fs.open(
      join(this.store.directory(this.id), "transport.stderr.log"),
      "a",
      0o600,
    );
    return { stdout, stderr };
  }
  async drain(final = false, ferry = false, writersStopped = false) {
    const files = [
      ["transport.stdout.log", "stdout"],
      ["transport.stderr.log", "stderr"],
      ...(ferry
        ? [
            ["ferry-home/logs/ferry.log", "stdout"],
            ["ferry-native.stderr.log", "stderr"],
          ]
        : []),
    ] as const;
    for (const [name, stream] of files) {
      await this.drainFile(name, stream as "stdout" | "stderr", final, writersStopped);
    }
    await writeJsonFileAtomic(
      join(this.store.directory(this.id), "transport-cursors.json"),
      this.positions,
      undefined,
      0o600,
    );
  }
  private async drainFile(
    name: string,
    stream: "stdout" | "stderr",
    final: boolean,
    writersStopped: boolean,
  ) {
    const file = join(this.store.directory(this.id), name);
    const handle = await fs.open(file, "r").catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!handle) return;
    try {
      const stat = await handle.stat();
      let position = this.positions[name];
      if (!position || position.inode !== stat.ino || position.offset > stat.size)
        position = { offset: 0, pending: "", inode: stat.ino };
      const buffer = Buffer.alloc(Math.min(stat.size - position.offset, 1024 * 1024));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position.offset);
      // Keep UTF-8 continuation bytes for the next read, along with incomplete credential lines.
      const complete = completeUtf8Bytes(buffer, bytesRead);
      const pending = position.pending + buffer.subarray(0, complete).toString("utf8");
      const end =
        final && position.offset + complete === stat.size
          ? pending.length
          : pending.lastIndexOf("\n") + 1;
      if (end > 0)
        await this.store.appendLog(this.id, stream as "stdout" | "stderr", pending.slice(0, end));
      position = {
        offset: position.offset + complete,
        pending: pending.slice(end),
        inode: stat.ino,
      };
      if (position.pending.length > 1024 * 1024) {
        position.pending = "";
        await this.store.appendLog(this.id, stream, "[oversized log line omitted]\n");
      }
      this.positions[name] = position;
      if (
        name.startsWith("transport.") &&
        writersStopped &&
        stat.size > 10 * 1024 * 1024 &&
        position.offset === stat.size
      ) {
        await fs.truncate(file, 0);
        position.offset = 0;
      }
    } finally {
      await handle.close();
    }
  }
}
