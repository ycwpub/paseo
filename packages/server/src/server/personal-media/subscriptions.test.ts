import { z } from "zod";
import { afterEach, beforeEach, expect, test } from "vitest";
import { fixture } from "./test-fixture.js";
import { SubscriptionService, type SubscriptionPorts } from "./subscriptions.js";

let f: Awaited<ReturnType<typeof fixture>>;
let service: SubscriptionService;
let ports: SubscriptionPorts;
let deliveries: string[];
const item = {
  id: "video",
  title: "Recording",
  body: "Watch",
  time: "2026-12-12T08:00:00Z",
  attachments: [
    {
      id: "v",
      mime: "video/mp4" as const,
      url: "https://example.com/video.mp4",
    },
  ],
};
const recipe = {
  mode: "items" as const,
  tool: "read.feed",
  args: {},
  itemsPath: "$.items",
  fields: {
    id: "$.id",
    title: "$.title",
    body: "$.body",
    time: "$.time",
    attachments: "$.attachments",
  },
  cursorArg: "cursor",
  nextCursorPath: "$.next",
};
beforeEach(async () => {
  f = await fixture();
  deliveries = [];
  ports = {
    catalog: () => [
      {
        name: "read.feed",
        readonly: true,
        input: z.object({ cursor: z.string().optional() }),
      },
      { name: "write.feed", readonly: false, input: z.object({}) },
    ],
    runTool: async () => ({ items: [item], next: "next" }),
    deliver: async (input) => {
      deliveries.push(input.key);
      return { receiptId: "delivered" };
    },
  };
  service = new SubscriptionService(f.store, ports);
});
afterEach(async () => {
  await f.close();
});
function poll() {
  return service.create({
    ownerId: "owner",
    id: "sub",
    sourceId: "feed",
    mode: "poll",
    recipe,
    intervalMs: 1000,
    enabled: true,
  });
}
test("poll pages atomically persist items/cursor, terminal since and video attachments", async () => {
  poll();
  const first = await service.poll("owner", "sub");
  expect(first.cursor).toBe("next");
  expect(first.sinceAt).toBe("2026-12-12T08:00:00Z");
  f.clock("2026-12-12T08:00:01Z");
  ports.runTool = async (args) => {
    expect(args.args).toEqual({ cursor: "next" });
    return { items: [item] };
  };
  const terminal = await service.poll("owner", "sub");
  expect(terminal.cursor).toBeUndefined();
  expect(terminal.sinceAt).toBe("2026-12-12T08:00:00Z");
  expect(terminal.health).toBe("healthy");
  expect(service.items("owner", "sub")).toHaveLength(1);
  expect(service.items("owner", "sub")[0]?.attachments[0]?.mime).toBe("video/mp4");
  await service.deliver("owner", "sub");
  await service.deliver("owner", "sub");
  expect(deliveries).toHaveLength(1);
});
test("repeated cursor pauses needs_recipe without ingesting invalid page or advancing since", async () => {
  poll();
  await service.poll("owner", "sub");
  f.clock("2026-12-12T08:00:01Z");
  ports.runTool = async () => ({
    items: [{ ...item, id: "not-committed" }],
    next: "next",
  });
  const bad = await service.poll("owner", "sub");
  expect(bad.health).toBe("needs_recipe");
  expect(bad.cursor).toBe("next");
  expect(service.items("owner", "sub")).toHaveLength(1);
});
test("recipes reject write tools, unsafe paths and invalid args; malformed page backs off atomically", async () => {
  expect(() =>
    service.create({
      ownerId: "owner",
      id: "write",
      sourceId: "feed",
      mode: "poll",
      recipe: { ...recipe, tool: "write.feed" },
      intervalMs: 1000,
      enabled: true,
    }),
  ).toThrow(expect.objectContaining({ code: "READ_ONLY_TOOL_REQUIRED" }));
  expect(() =>
    service.create({
      ownerId: "owner",
      id: "path",
      sourceId: "feed",
      mode: "poll",
      recipe: { ...recipe, itemsPath: "$.__proto__" },
      intervalMs: 1000,
      enabled: true,
    }),
  ).toThrow();
  poll();
  ports.runTool = async () => ({
    items: [item, { title: "bad" }],
    next: "next",
  });
  const bad = await service.poll("owner", "sub");
  expect(bad.health).toBe("backoff");
  expect(bad.cursor).toBeUndefined();
  expect(service.items("owner", "sub")).toEqual([]);
});
test("one durable poll claim and deletion reject late async pages without resurrection", async () => {
  poll();
  let release!: (value: unknown) => void;
  ports.runTool = () =>
    new Promise((r) => {
      release = r;
    });
  const pending = service.poll("owner", "sub");
  expect((await service.poll("owner", "sub")).health).toBe("running");
  const sub = service.get("owner", "sub");
  service.delete({
    ownerId: "owner",
    id: "sub",
    expectedRevision: sub.revision,
  });
  release({ items: [item], next: "next" });
  await expect(pending).rejects.toMatchObject({ code: "DELETED" });
  expect(f.db.read((sql) => sql.all("SELECT * FROM personal_media_items"))).toEqual([]);
  expect(() => poll()).toThrow(expect.objectContaining({ code: "DELETED" }));
});
test("push replay and bounded delivery partial failures persist independently of collection", async () => {
  service.create({
    ownerId: "owner",
    id: "sub",
    sourceId: "webhook",
    mode: "push",
    enabled: true,
  });
  const push = { ownerId: "owner", id: "sub", key: "event", items: [item] };
  const result = service.push(push);
  expect(service.push(push)).toEqual(result);
  expect(() => service.push({ ...push, items: [] })).toThrow(
    expect.objectContaining({ code: "KEY_CONFLICT" }),
  );
  ports.deliver = async () => {
    throw new Error("response lost");
  };
  expect((await service.deliver("owner", "sub"))[0]?.status).toBe("unknown");
  expect(await service.deliver("owner", "sub")).toEqual([]);
  expect(service.items("owner", "sub")).toHaveLength(1);
  expect(() => service.items("owner", "sub", 10000)).toThrow();
});

test("snapshot recipes without source timestamps do not redeliver unchanged content", async () => {
  service.create({
    ownerId: "owner",
    id: "sub",
    sourceId: "feed",
    mode: "poll",
    recipe: {
      mode: "snapshot",
      tool: "read.feed",
      args: {},
      itemsPath: "$.snapshot",
      fields: { title: "$.title", body: "$.body" },
    },
    intervalMs: 1000,
    enabled: true,
  });
  ports.runTool = async () => ({
    snapshot: { title: "Status", body: "unchanged" },
  });
  await service.poll("owner", "sub");
  await service.deliver("owner", "sub");
  f.clock("2026-12-12T08:00:01Z");
  await service.poll("owner", "sub");
  await service.deliver("owner", "sub");
  expect(service.items("owner", "sub")).toHaveLength(1);
  expect(deliveries).toHaveLength(1);
});

test("recovered read-only polls reject late results and preserve their prior cursor", async () => {
  poll();
  let release!: (value: unknown) => void;
  ports.runTool = () =>
    new Promise((r) => {
      release = r;
    });
  const pending = service.poll("owner", "sub");
  const claimed = service.get("owner", "sub");
  const recovered = service.recoverPoll({
    ownerId: "owner",
    id: "sub",
    expectedRevision: claimed.revision,
  });
  expect(recovered.health).toBe("backoff");
  release({ items: [item], next: "late" });
  await expect(pending).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
  expect(service.items("owner", "sub")).toEqual([]);
  expect(service.get("owner", "sub").cursor).toBeUndefined();
});

test("concurrent delivery, replacement and deletion never resurrect an old item", async () => {
  service.create({
    ownerId: "owner",
    id: "sub",
    sourceId: "feed",
    mode: "push",
    enabled: true,
  });
  service.push({ ownerId: "owner", id: "sub", key: "first", items: [item] });
  let release!: (value: { receiptId: string }) => void;
  ports.deliver = () =>
    new Promise((r) => {
      release = r;
    });
  const pending = service.deliver("owner", "sub");
  expect(await service.deliver("owner", "sub")).toEqual([]);
  service.push({
    ownerId: "owner",
    id: "sub",
    key: "revised",
    items: [{ ...item, body: "revised" }],
  });
  release({ receiptId: "old-delivery" });
  expect(await pending).toEqual([{ id: item.id, status: "unknown" }]);
  expect(service.deliveryHealth("owner", "sub")[0]?.status).toBe("pending");
  const current = service.get("owner", "sub");
  service.delete({
    ownerId: "owner",
    id: "sub",
    expectedRevision: current.revision,
  });
  expect(f.db.read((sql) => sql.all("SELECT * FROM personal_media_items"))).toEqual([]);
  expect(JSON.stringify(f.store.sync({ ownerId: "owner", after: 0 }))).not.toContain("video.mp4");
});

test("changing source identity is rejected rather than rerouting existing private items", () => {
  const sub = service.create({
    ownerId: "owner",
    id: "sub",
    sourceId: "feed",
    mode: "push",
    enabled: true,
  });
  service.push({ ownerId: "owner", id: "sub", key: "first", items: [item] });
  expect(() => service.update({ ...sub, sourceId: "other", expectedRevision: 2 })).toThrow(
    expect.objectContaining({ code: "SOURCE_IMMUTABLE" }),
  );
});

test("verified delivery outcomes are adopted without a duplicate send", async () => {
  service.create({
    ownerId: "owner",
    id: "sub",
    sourceId: "feed",
    mode: "push",
    enabled: true,
  });
  service.push({ ownerId: "owner", id: "sub", key: "first", items: [item] });
  ports.deliver = async () => {
    throw new Error("response lost");
  };
  await service.deliver("owner", "sub");
  f.db.write((sql) =>
    sql.run(
      "UPDATE personal_media_receipts SET payload=? WHERE kind='subscription.delivery'",
      JSON.stringify({ status: "done", result: { receiptId: "verified" } }),
    ),
  );
  expect(service.reconcileDeliveries("owner", "sub")).toBe(1);
  expect(service.deliveryHealth("owner", "sub")[0]?.status).toBe("done");
  expect(await service.deliver("owner", "sub")).toEqual([]);
});
