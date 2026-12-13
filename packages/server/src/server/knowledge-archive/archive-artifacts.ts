import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import type { ArchiveAttachment, ArchivedRecord } from "@getpaseo/protocol/knowledge-archive";
import { ArchivedRecordSchema } from "@getpaseo/protocol/knowledge-archive";
import { ArchiveError } from "./archive-access.js";
import { readAttachmentFile } from "./archive-files.js";

export interface AttachmentFile {
  name: string;
  path: string;
}
export interface AttachmentDigest extends Pick<ArchiveAttachment, "name" | "hash"> {
  identity?: string;
}
export type ArchiveFault = (
  phase: "body-written" | "attachment-written" | "published" | "before-commit" | "forget-files",
) => void | Promise<void>;
export function digest(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex");
}
export async function syncDirectory(directory: string): Promise<void> {
  const handle = await open(directory, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
async function writeDurable(file: string, data: string | Buffer): Promise<void> {
  const handle = await open(file, "wx", 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
}
export interface PublishedArtifact {
  artifact: string;
  record: ArchivedRecord;
}
export async function readArtifactRecord(
  root: string,
  artifact: string,
  expected: Pick<ArchivedRecord, "sourceId" | "id" | "revision">,
): Promise<ArchivedRecord> {
  if (!/^[a-f0-9]{64}$/.test(artifact))
    throw new ArchiveError("conflict", "Invalid archive artifact");
  const manifest = await readFile(path.join(root, "objects", artifact, "manifest.json"), "utf8");
  if (digest(manifest) !== artifact)
    throw new ArchiveError("conflict", "Archive manifest checksum mismatch");
  const record = ArchivedRecordSchema.parse(JSON.parse(manifest));
  if (
    record.sourceId !== expected.sourceId ||
    record.id !== expected.id ||
    record.revision !== expected.revision
  )
    throw new ArchiveError("conflict", "Archive manifest identity mismatch");
  return record;
}
export function verifyAttachments(
  actual: readonly ArchiveAttachment[],
  expected: readonly Pick<ArchiveAttachment, "name" | "hash">[],
): void {
  if (
    actual.length !== expected.length ||
    actual.some(
      (file, index) => file.name !== expected[index]?.name || file.hash !== expected[index]?.hash,
    )
  )
    throw new ArchiveError("conflict", "Attachment bytes changed during publication");
}
export async function publishArtifact(input: {
  root: string;
  record: ArchivedRecord;
  attachments: readonly AttachmentFile[];
  expectedAttachments?: readonly AttachmentDigest[];
  fault: ArchiveFault;
}): Promise<PublishedArtifact> {
  if (input.attachments.length > 64) throw new Error("Too many attachments");
  const staging = path.join(input.root, "staging");
  const objects = path.join(input.root, "objects");
  await mkdir(staging, { recursive: true, mode: 0o700 });
  await mkdir(objects, { recursive: true, mode: 0o700 });
  const temporary = path.join(staging, randomUUID());
  await mkdir(temporary, { mode: 0o700 });
  const attachments: ArchiveAttachment[] = [];
  try {
    await writeDurable(path.join(temporary, "body.txt"), input.record.body);
    await input.fault("body-written");
    for (const [index, attachment] of input.attachments.entries()) {
      if (attachments.some((entry) => entry.name === attachment.name))
        throw new Error("Duplicate attachment name");
      const { data } = await readAttachmentFile(
        attachment.path,
        input.expectedAttachments?.[index]?.identity,
      );
      attachments.push({
        name: attachment.name,
        hash: digest(data),
        size: data.length,
      });
      await writeDurable(path.join(temporary, `attachment-${index}`), data);
      await input.fault("attachment-written");
    }
    if (input.expectedAttachments) verifyAttachments(attachments, input.expectedAttachments);
    const record = ArchivedRecordSchema.parse({ ...input.record, attachments });
    const manifest = JSON.stringify(record);
    await writeDurable(path.join(temporary, "manifest.json"), manifest);
    await syncDirectory(temporary);
    const artifact = digest(manifest);
    await rename(temporary, path.join(objects, artifact)).catch(
      async (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOTEMPTY" && error.code !== "EEXIST") throw error;
        if ((await readFile(path.join(objects, artifact, "manifest.json"), "utf8")) !== manifest)
          throw error;
        if ((await readFile(path.join(objects, artifact, "body.txt"), "utf8")) !== record.body)
          throw new ArchiveError("conflict", "Existing archive body is corrupted");
        for (const [index, attachment] of record.attachments.entries()) {
          const { data } = await readAttachmentFile(
            path.join(objects, artifact, `attachment-${index}`),
          );
          if (digest(data) !== attachment.hash || data.length !== attachment.size)
            throw new ArchiveError("conflict", "Existing archive attachment is corrupted");
        }
        await rm(temporary, { recursive: true, force: true });
      },
    );
    await syncDirectory(objects);
    await input.fault("published");
    return { artifact, record };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
