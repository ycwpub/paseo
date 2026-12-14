import { object, text } from "./ark-wire.js";
interface Event {
  event: string;
  data: string;
}
class SecretBuffer {
  private pending = "";
  constructor(private readonly secrets: readonly string[]) {}
  push(value: string, final = false): string {
    this.pending += value;
    this.pending = this.secrets.reduce(
      (result, secret) => result.replaceAll(secret, "[redacted]"),
      this.pending,
    );
    let retained = 0;
    if (!final)
      for (const secret of this.secrets)
        for (let size = 1; size < secret.length; size++)
          if (this.pending.endsWith(secret.slice(0, size))) retained = Math.max(retained, size);
    const end = this.pending.length - retained;
    const output = this.pending.slice(0, end);
    this.pending = this.pending.slice(end);
    return output;
  }
}
interface HeldDelta {
  buffer: SecretBuffer;
  template: Event;
  path: (string | number)[];
}
function incremental(path: (string | number)[]): boolean {
  const field = path.at(-1);
  return (
    field === "delta" ||
    (path.includes("delta") &&
      ["content", "text", "arguments", "partial_json"].includes(String(field)))
  );
}
function setPath(value: unknown, path: (string | number)[], replacement: string) {
  let parent = value as Record<string, unknown>;
  for (const part of path.slice(0, -1)) parent = parent[part] as Record<string, unknown>;
  parent[path.at(-1)!] = replacement;
}
function clearDeltas(
  value: unknown,
  clean: (value: string) => string,
  path: (string | number)[] = [],
): unknown {
  if (typeof value === "string") return incremental(path) ? "" : clean(value);
  if (Array.isArray(value))
    return value.map((entry, index) => clearDeltas(entry, clean, [...path, index]));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, clearDeltas(entry, clean, [...path, key])]),
    );
  return value;
}
export async function* redactArkEvents(
  events: AsyncIterable<Event>,
  secrets: readonly string[],
): AsyncGenerator<Event> {
  const held = new Map<string, HeldDelta>();
  let sequence = 0;
  const clean = (value: string) =>
    secrets.reduce((result, secret) => result.replaceAll(secret, "[redacted]"), value);
  const serialize = (value: unknown, event: Event): Event => {
    const record = object(value);
    if ((text(record.type) || event.event).startsWith("response."))
      record.sequence_number = sequence++;
    return { event: event.event, data: JSON.stringify(record) };
  };
  function walk(
    value: unknown,
    path: (string | number)[],
    identity: string,
    event: Event,
  ): unknown {
    if (typeof value === "string") {
      if (!incremental(path)) return clean(value);
      // Array offsets vary between chunks; enclosing objects carry the stable choice/tool index.
      const key = `${identity}:${path.filter((part) => typeof part === "string").join(".")}`;
      let delta = held.get(key);
      if (!delta) {
        delta = { buffer: new SecretBuffer(secrets), template: event, path };
        held.set(key, delta);
      }
      delta.template = event;
      delta.path = path;
      return delta.buffer.push(value);
    }
    if (Array.isArray(value))
      return value.map((entry, index) => walk(entry, [...path, index], identity, event));
    if (value && typeof value === "object") {
      const record = object(value);
      const scoped = `${identity}:${record.item_id ?? record.index ?? record.output_index ?? ""}`;
      return Object.fromEntries(
        Object.entries(record).map(([key, entry]) => [
          key,
          walk(entry, [...path, key], scoped, event),
        ]),
      );
    }
    return value;
  }
  function* flush(matches: (delta: HeldDelta) => boolean = () => true): Generator<Event> {
    for (const [key, delta] of held) {
      if (!matches(delta)) continue;
      held.delete(key);
      const remainder = delta.buffer.push("", true);
      if (!remainder) continue;
      const value = object(clearDeltas(JSON.parse(delta.template.data), clean));
      setPath(value, delta.path, remainder);
      if (Array.isArray(value.choices)) {
        const choice = object(value.choices[Number(delta.path[1])]);
        const content = object(choice.delta);
        if (Array.isArray(content.tool_calls)) {
          const call = object(
            content.tool_calls[Number(delta.path[delta.path.indexOf("tool_calls") + 1])],
          );
          choice.delta = {
            tool_calls: [{ index: call.index, function: { arguments: remainder } }],
          };
        } else choice.delta = { content: remainder };
        value.choices = [choice];
      }
      yield serialize(value, delta.template);
    }
  }
  function endsDelta(value: Record<string, unknown>, type: string, delta: HeldDelta) {
    const previous = object(JSON.parse(delta.template.data));
    if (type === "content_block_stop") return previous.index === value.index;
    if (!type.startsWith("response.") || !type.endsWith(".done")) return false;
    const itemId = value.item_id ?? object(value.item).id;
    const itemMatches =
      previous.item_id !== undefined && itemId !== undefined
        ? previous.item_id === itemId
        : previous.output_index === undefined ||
          value.output_index === undefined ||
          previous.output_index === value.output_index;
    if (!itemMatches) return false;
    if (type === "response.output_item.done") return true;
    const contentMatches =
      previous.content_index === undefined ||
      value.content_index === undefined ||
      previous.content_index === value.content_index;
    return (
      contentMatches &&
      (type === "response.content_part.done" ||
        text(previous.type) === type.replace(/\.done$/, ".delta"))
    );
  }
  for await (const event of events) {
    if (event.data === "[DONE]") {
      yield* flush();
      yield event;
      continue;
    }
    const value = object(JSON.parse(event.data));
    const type = text(value.type) || event.event;
    if (/response\.(completed|incomplete|failed)|message_stop/.test(type)) yield* flush();
    else yield* flush((delta) => endsDelta(value, type, delta));
    yield serialize(walk(value, [], type, event), event);
  }
  yield* flush();
}
