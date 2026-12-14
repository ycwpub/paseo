import type { ArkAgent } from "@getpaseo/protocol/ark-models";
import {
  ArkAgentSchema,
  ArkConnectionIdSchema,
  ArkModelIdSchema,
} from "@getpaseo/protocol/ark-models";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

export interface ArkRuntimeRegistration {
  connectionId: string;
  modelIds: string[];
  agent: ArkAgent;
  state: "active" | "inactive";
  pid?: number;
  files: string[];
}
export interface ArkRuntimeCleanup {
  warnings: string[];
  commit(): Promise<void>;
  rollback(): Promise<void>;
}
interface CleanupSelection {
  connectionIds: string[];
  agent: ArkAgent;
  modelIds?: string[];
  modelRefs?: { connectionId: string; modelId: string }[];
}
const RecordSchema = z.object({
  version: z.literal(1),
  connectionId: ArkConnectionIdSchema,
  modelIds: z.array(ArkModelIdSchema).min(1),
  agent: ArkAgentSchema,
  state: z.enum(["active", "inactive"]),
  pid: z.number().int().positive().optional(),
  files: z.array(z.object({ path: z.string(), hash: z.string().regex(/^[a-f0-9]{64}$/) })).min(1),
});
const hash = (content: Buffer) => createHash("sha256").update(content).digest("hex");
const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
function selectedModels(record: z.infer<typeof RecordSchema>, selection: CleanupSelection) {
  return record.modelIds.every(
    (id) =>
      (!selection.modelIds || selection.modelIds.includes(id)) &&
      (!selection.modelRefs ||
        selection.modelRefs.some(
          (ref) => ref.connectionId === record.connectionId && ref.modelId === id,
        )),
  );
}
function selectedRecord(record: z.infer<typeof RecordSchema>, selection: CleanupSelection) {
  return (
    selection.connectionIds.includes(record.connectionId) &&
    record.agent === selection.agent &&
    selectedModels(record, selection)
  );
}
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
interface Backup {
  original: string;
  backup: string;
  hash: string;
}

export class ArkRuntimeLedger {
  private readonly root: string;
  private readonly ownership: string;
  constructor(private readonly home: string) {
    this.home = path.resolve(home);
    this.root = path.join(this.home, "ark", "runtime");
    this.ownership = path.join(this.root, ".ownership");
  }
  private async boundary(target: string, createDirectories = false) {
    const relative = path.relative(this.home, target);
    if (relative.startsWith("..") || path.isAbsolute(relative))
      throw new Error("Unsafe runtime path");
    let current = this.home;
    const parts = relative.split(path.sep);
    for (let i = -1; i < parts.length; i++) {
      if (i >= 0) current = path.join(current, parts[i]!);
      const directory = i < parts.length - 1;
      let info = await lstat(current).catch(async (error) => {
        if (!absent(error)) throw error;
        if (!directory || !createDirectories) return undefined;
        await mkdir(current, { mode: 0o700 }).catch((mkdirError) => {
          if ((mkdirError as NodeJS.ErrnoException).code !== "EEXIST") throw mkdirError;
        });
        return lstat(current);
      });
      if (!info) {
        if (directory) throw new Error("Missing runtime directory");
        continue;
      }
      if (
        info.isSymbolicLink() ||
        (directory && !info.isDirectory()) ||
        (!directory && !info.isFile())
      )
        throw new Error("Unsafe runtime symlink or file type");
      if (createDirectories && directory && i >= 0) await chmod(current, 0o700);
    }
  }
  private artifact(file: string) {
    const target = path.resolve(file);
    const relative = path.relative(this.root, target);
    if (
      !relative ||
      relative.startsWith("..") ||
      path.isAbsolute(relative) ||
      relative.split(path.sep).some((part) => part.startsWith("."))
    )
      throw new Error("Unsafe artifact outside runtime boundary");
    return target;
  }
  private async read(file: string) {
    await this.boundary(file);
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.nlink !== 1) throw new Error("Unsafe runtime file or hard link");
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  }
  async register(registration: ArkRuntimeRegistration): Promise<string> {
    const files = [];
    for (const input of registration.files) {
      const file = this.artifact(input);
      files.push({ path: file, hash: hash(await this.read(file)) });
    }
    const record = RecordSchema.parse({ ...registration, version: 1, files });
    const destination = path.join(this.ownership, randomUUID() + ".json");
    await this.boundary(destination, true);
    await writeFile(destination, JSON.stringify(record), { flag: "wx", mode: 0o600 });
    return destination;
  }
  async setActivity(
    registration: string,
    activity: { state: "active" | "inactive"; pid?: number },
  ): Promise<void> {
    const destination = path.resolve(registration);
    if (
      path.dirname(destination) !== this.ownership ||
      !/^[a-f0-9-]+\.json$/.test(path.basename(destination))
    )
      throw new Error("Unsafe ownership ledger path");
    const before = await this.read(destination);
    const record = RecordSchema.parse({
      ...RecordSchema.parse(JSON.parse(before.toString())),
      ...activity,
    });
    const temporary = path.join(this.ownership, "." + randomUUID());
    await this.boundary(temporary);
    await writeFile(temporary, JSON.stringify(record), { flag: "wx", mode: 0o600 });
    try {
      if (hash(await this.read(destination)) !== hash(before))
        throw new Error("Runtime ownership changed; retry");
      await this.boundary(destination);
      await rename(temporary, destination);
    } finally {
      await unlink(temporary).catch((error) => {
        if (!absent(error)) throw error;
      });
    }
  }
  private async protectedFiles(selection: CleanupSelection): Promise<Set<string>> {
    const files = new Set<string>();
    await this.boundary(path.join(this.ownership, "probe.json"));
    for (const name of (await readdir(this.ownership)).filter((entry) =>
      /^[a-f0-9-]+\.json$/.test(entry),
    )) {
      try {
        const record = RecordSchema.parse(
          JSON.parse((await this.read(path.join(this.ownership, name))).toString()),
        );
        if (
          record.state !== "inactive" ||
          (record.pid !== undefined && alive(record.pid)) ||
          !selectedRecord(record, selection)
        )
          record.files.forEach((file) => files.add(path.resolve(file.path)));
      } catch {
        /* Malformed records never establish ownership. */
      }
    }
    return files;
  }
  private async moveArtifact(
    candidate: { path: string; hash: string },
    backupDirectory: string,
    ledgerPath: string,
    bytes: Buffer,
    record: z.infer<typeof RecordSchema>,
    backups: Backup[],
    selection: CleanupSelection,
  ) {
    const backup = path.join(backupDirectory, randomUUID());
    await this.boundary(backup, true);
    // Recheck ownership, activity and content immediately before and after the atomic move.
    const active = await this.protectedFiles(selection);
    if (record.files.some((file) => active.has(path.resolve(file.path))))
      throw new Error("Active runtime artifact");
    if (
      hash(await this.read(ledgerPath)) !== hash(bytes) ||
      hash(await this.read(candidate.path)) !== candidate.hash
    )
      throw new Error("Runtime artifact changed during cleanup");
    await rename(candidate.path, backup);
    const moved = { original: candidate.path, backup, hash: candidate.hash };
    backups.push(moved);
    // Rollback owns the bytes actually moved, even if an external writer won the pre-move race.
    moved.hash = hash(await this.read(backup));
    if (moved.hash !== candidate.hash) throw new Error("Runtime artifact changed during cleanup");
    await chmod(backup, 0o600);
  }
  private async cleanupEntry(
    ledgerPath: string,
    selection: CleanupSelection,
    activeFiles: Set<string>,
    backups: Backup[],
    warnings: string[],
    restore: (backup: Backup) => Promise<void>,
  ) {
    let bytes: Buffer;
    let record: z.infer<typeof RecordSchema>;
    try {
      bytes = await this.read(ledgerPath);
      record = RecordSchema.parse(JSON.parse(bytes.toString()));
    } catch {
      warnings.push("Invalid or unsafe ownership entry preserved.");
      return;
    }
    if (!selection.connectionIds.includes(record.connectionId) || record.agent !== selection.agent)
      return;
    if (!selectedModels(record, selection)) {
      warnings.push("Shared runtime artifact preserved.");
      return;
    }
    if (
      record.state !== "inactive" ||
      (record.pid !== undefined && alive(record.pid)) ||
      record.files.some((file) => activeFiles.has(path.resolve(file.path)))
    ) {
      warnings.push("Active or shared runtime artifact preserved.");
      return;
    }
    const candidates = [...record.files, { path: ledgerPath, hash: hash(bytes) }];
    try {
      for (const file of record.files) this.artifact(file.path);
      for (const file of candidates) {
        if (hash(await this.read(file.path)) !== file.hash)
          throw new Error("Changed runtime artifact");
      }
    } catch {
      warnings.push("Changed or unsafe runtime artifact preserved.");
      return;
    }
    const start = backups.length;
    const backupDirectory = path.join(this.root, ".cleanup", randomUUID());
    try {
      for (const candidate of candidates)
        await this.moveArtifact(
          candidate,
          backupDirectory,
          ledgerPath,
          bytes,
          record,
          backups,
          selection,
        );
    } catch (error) {
      warnings.push("Changed or unsafe runtime artifact preserved during cleanup.");
      for (const moved of backups.splice(start).toReversed()) await restore(moved);
      throw error;
    }
  }
  async prepareCleanup(selection: CleanupSelection): Promise<ArkRuntimeCleanup> {
    const warnings = [
      "Native global configuration unchanged: no native global writer is registered.",
    ];
    const backups: Backup[] = [];
    const restore = async (backup: Backup) => {
      try {
        await this.boundary(backup.original);
        await this.boundary(backup.backup);
        if (hash(await this.read(backup.backup)) !== backup.hash) throw new Error("Changed backup");
        // Exclusive link restores a missing file without replacing an external writer's content.
        await link(backup.backup, backup.original);
        await unlink(backup.backup);
      } catch (error) {
        warnings.push("Rollback preserved conflicting runtime content; private backup retained.");
        if ((error as NodeJS.ErrnoException).code !== "EEXIST")
          warnings.push("Runtime backup could not be restored safely.");
      }
    };
    const transaction: ArkRuntimeCleanup = {
      warnings,
      rollback: async () => {
        for (const backup of backups.toReversed()) await restore(backup);
      },
      commit: async () => {
        for (const backup of backups) {
          try {
            if (hash(await this.read(backup.backup)) !== backup.hash) {
              warnings.push("Changed private backup retained.");
              continue;
            }
            await unlink(backup.backup);
          } catch {
            warnings.push("Private cleanup backup retained; manual inspection required.");
          }
        }
      },
    };
    let entries: string[];
    try {
      await this.boundary(path.join(this.ownership, "probe.json"));
      entries = await readdir(this.ownership);
    } catch (error) {
      if (!absent(error))
        warnings.push("Runtime ownership ledger unavailable or unsafe; artifacts preserved.");
      return transaction;
    }
    try {
      const names = entries.filter((name) => /^[a-f0-9-]+\.json$/.test(name)).sort();
      const activeFiles = await this.protectedFiles(selection);
      for (const name of names) {
        await this.cleanupEntry(
          path.join(this.ownership, name),
          selection,
          activeFiles,
          backups,
          warnings,
          restore,
        );
      }
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
    return transaction;
  }
}
