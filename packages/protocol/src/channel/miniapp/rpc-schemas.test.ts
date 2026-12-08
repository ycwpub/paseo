import { expect, test } from "vitest";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "../../messages.js";

test("registers miniapp directory requests, responses and full snapshot pushes", () => {
  const directory = {
    contacts: [{ id: "id", name: "名称", appId: "WX001", updatedAt: "2026-12-08T00:00:00.000Z" }],
    revision: 1,
  };
  for (const [operation, fields] of [
    ["list", {}],
    ["create", { input: { name: "名称", appId: "WX001" } }],
    ["update", { id: "id", input: { name: "名称", appId: "WX001" } }],
    ["delete", { ids: ["id"] }],
  ] as const) {
    expect(
      SessionInboundMessageSchema.parse({
        type: `channel.miniapp.directory.${operation}.request`,
        requestId: "rpc",
        ...fields,
      }),
    ).toMatchObject(fields);
    expect(
      SessionOutboundMessageSchema.parse({
        type: `channel.miniapp.directory.${operation}.response`,
        payload: { requestId: "rpc", directory, error: null },
      }),
    ).toMatchObject({ payload: { directory } });
  }
  expect(
    SessionOutboundMessageSchema.parse({
      type: "channel.miniapp.directory.changed",
      payload: { directory },
    }),
  ).toMatchObject({ payload: { directory } });
  expect(
    SessionInboundMessageSchema.safeParse({
      type: "channel.miniapp.directory.update.request",
      requestId: "rpc",
      input: { name: "名称", appId: "WX001" },
    }).success,
  ).toBe(false);
});
