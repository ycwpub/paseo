import path from "node:path";

// HTTP history and legacy RPC audit records share a file, including across store instances.
const pending = new Map<string, Promise<unknown>>();

export function runAuditFileOperation<T>(
  filePath: string,
  operation: () => Promise<T>,
): Promise<T> {
  const key = path.resolve(filePath);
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
