import { AsyncLocalStorage } from "node:async_hooks";
import { chmod, mkdir, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import pLimit from "p-limit";
import { PRIVATE_DIRECTORY_MODE, PRIVATE_FILE_MODE } from "../private-files.js";

/** Serialize the whole operation, including nested store operations. */
export class StoreOperations {
  private readonly limit = pLimit(1);
  private readonly context = new AsyncLocalStorage<{ active: boolean }>();
  private storageError: unknown;

  assertAvailable(): void {
    if (this.storageError) throw this.storageError;
  }

  detached<T>(operation: () => T): T {
    return this.context.exit(operation);
  }

  async run<T>(operation: () => Promise<T>): Promise<T> {
    this.assertAvailable();
    if (this.context.getStore()?.active) return await operation();
    return this.limit(() =>
      this.context.run({ active: true }, async () => {
        this.assertAvailable();
        const context = this.context.getStore()!;
        try {
          return await operation();
        } catch (error) {
          if (typeof (error as NodeJS.ErrnoException)?.code === "string") {
            this.storageError = error;
          }
          throw error;
        } finally {
          context.active = false;
        }
      }),
    );
  }
}

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function readOptionalFile(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function drainTasks(tasks: Iterable<Promise<unknown>>): Promise<void> {
  const results = await Promise.allSettled(tasks);
  const errors = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
  if (errors.length) throw new AggregateError(errors, "Background tasks failed during shutdown");
}

export async function writePrivateBinaryAtomic(
  filePath: string,
  bytes: NodeJS.ArrayBufferView,
): Promise<void> {
  const directory = path.dirname(filePath);
  await mkdir(directory, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  if (process.platform !== "win32") await chmod(directory, PRIVATE_DIRECTORY_MODE);
  const destination = await realpath(filePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return filePath;
    throw error;
  });
  const temporary = path.join(
    path.dirname(destination),
    `.${path.basename(destination)}.${process.pid}.${randomUUID()}`,
  );
  try {
    const handle = await open(temporary, "wx", PRIVATE_FILE_MODE);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}
