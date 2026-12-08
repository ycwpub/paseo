export const RECOVERY_INPUT_BYTES = 256 * 1024;
export const RECOVERY_INPUT_DEPTH = 32;
export const RECOVERY_COLLECTION_ITEMS = 1024;
export const RECOVERY_INPUT_NODES = 8192;
export const RECOVERY_ERROR_BYTES = 2000;

export function recoveryError(error: unknown): string {
  const message = error instanceof Error ? error.message : "Recovery outcome unknown";
  let bytes = 0;
  let result = "";
  for (const character of message) {
    const size = Buffer.byteLength(character);
    if (bytes + size > RECOVERY_ERROR_BYTES) break;
    result += character;
    bytes += size;
  }
  return result;
}

function collectionKeys(item: object): (string | symbol)[] {
  const array = Array.isArray(item);
  const prototype = Object.getPrototypeOf(item);
  // Dense ordinary arrays only: inherited hooks can change JSON bytes before cloning.
  if (array && prototype !== Array.prototype) throw new Error("Unsupported recovery input");
  if (!array && prototype !== Object.prototype && prototype !== null)
    throw new Error("Unsupported recovery input");
  const keys = Reflect.ownKeys(item).filter((key) => !array || key !== "length");
  if (keys.length > RECOVERY_COLLECTION_ITEMS || (array && item.length > RECOVERY_COLLECTION_ITEMS))
    throw new Error("Recovery input collection limit");
  if (array && keys.length !== item.length) throw new Error("Unsupported recovery input");
  return keys;
}

export function boundedRecoveryInput<T>(value: T): T {
  const ancestors = new Set<object>();
  let nodes = 0;
  function visit(item: unknown, depth: number): void {
    if (++nodes > RECOVERY_INPUT_NODES) throw new Error("Recovery input node limit");
    if (depth > RECOVERY_INPUT_DEPTH) throw new Error("Recovery input depth limit");
    if (item === null || typeof item === "string" || typeof item === "boolean") return;
    if (typeof item === "number" && Number.isFinite(item) && !Object.is(item, -0)) return;
    if (typeof item !== "object" || item === null) throw new Error("Unsupported recovery input");
    const array = Array.isArray(item);
    if (ancestors.has(item)) throw new Error("Unsupported recovery input");
    const keys = collectionKeys(item);
    ancestors.add(item);
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(item, key)!;
      if (typeof key !== "string" || !descriptor.enumerable || !("value" in descriptor))
        throw new Error("Unsupported recovery input");
      if (array && !/^(0|[1-9][0-9]*)$/.test(key)) throw new Error("Unsupported recovery input");
      visit(descriptor.value, depth + 1);
    }
    ancestors.delete(item);
  }
  visit(value, 0);
  const serialized = JSON.stringify(value);
  if (typeof serialized !== "string") throw new Error("Unsupported recovery input");
  if (Buffer.byteLength(serialized) > RECOVERY_INPUT_BYTES)
    throw new Error("Recovery input byte limit");
  return structuredClone(value);
}
