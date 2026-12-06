import { access } from "node:fs/promises";
import path from "node:path";

export async function projectPathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

const pending = new Map<string, Promise<unknown>>();

export function runProjectStorageOperation<T>(
  root: string,
  operation: () => Promise<T>,
): Promise<T> {
  const key = path.resolve(root);
  const previous = pending.get(key) ?? Promise.resolve();
  const result = previous.catch(() => undefined).then(operation);
  pending.set(key, result);
  void result
    .finally(() => {
      if (pending.get(key) === result) pending.delete(key);
    })
    .catch(() => undefined);
  return result;
}
