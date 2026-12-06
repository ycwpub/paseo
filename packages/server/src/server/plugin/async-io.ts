import { access, chmod, mkdir } from "node:fs/promises";
import { PRIVATE_DIRECTORY_MODE } from "../private-files.js";

export async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

export async function ensurePrivateDirectoryAsync(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  if (process.platform !== "win32") {
    await chmod(directory, PRIVATE_DIRECTORY_MODE).catch(() => {});
  }
}

// Serialize the entire read-modify-write, not only the final filesystem write.
export class AsyncQueue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    this.tail = result.catch(() => {});
    return result;
  }
}
