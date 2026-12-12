import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import type { z } from "zod";

/** Each plugin process belongs to one daemon home; never store host state in the checkout. */
export function workbenchDirectory(server?: { readonly dataDirectory?: string }): string {
  if (server?.dataDirectory) return server.dataDirectory;
  return path.join(
    process.env.PASEO_HOME || path.join(homedir(), ".paseo"),
    "agent-dock-workbench",
  );
}

/** Atomic, serialized persistence. Reads expose clones, never mutable committed state. */
export class DurableStore<T> {
  private state: T | undefined;
  private tail: Promise<void> = Promise.resolve();
  constructor(
    private readonly file: string,
    private readonly schema: z.ZodType<T>,
    private readonly initial: () => T,
  ) {}

  async read(): Promise<T> {
    await this.tail;
    return structuredClone(await this.load());
  }

  update<R>(mutate: (draft: T) => R | Promise<R>): Promise<R> {
    const operation = this.tail.then(async () => {
      const draft = structuredClone(await this.load());
      const result = await mutate(draft);
      const validated = this.schema.parse(draft);
      await this.persist(validated);
      this.state = validated;
      return result;
    });
    this.tail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async persist(value: T): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(value), { encoding: "utf8", mode: 0o600 });
      await rename(temporary, this.file);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  private async load(): Promise<T> {
    if (this.state !== undefined) return this.state;
    try {
      this.state = this.schema.parse(JSON.parse(await readFile(this.file, "utf8")));
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      this.state = this.schema.parse(this.initial());
    }
    return this.state;
  }
}
