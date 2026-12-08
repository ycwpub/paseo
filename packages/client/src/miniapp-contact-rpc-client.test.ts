import { expect, test, vi } from "vitest";
import { DaemonResourceRpcClient, type FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

test("routes all contact methods with input and matching response types", async () => {
  const result = { requestId: "rpc", directory: { contacts: [], revision: 1 }, error: null };
  const request = vi.fn(async (_params: Parameters<FeatureRpcRequest>[0]) => result);
  const client = new DaemonResourceRpcClient(request);
  const input = { name: "小程序", appId: "wx123" };
  expect(await client.listMiniappContacts({ requestId: "list" })).toEqual(result);
  await client.createMiniappContact(input);
  await client.updateMiniappContact("record", input);
  await client.deleteMiniappContacts(["record"]);
  expect(request.mock.calls.map(([params]) => params)).toEqual([
    {
      requestId: "list",
      message: { type: "channel.miniapp.directory.list.request" },
      responseType: "channel.miniapp.directory.list.response",
    },
    {
      message: { type: "channel.miniapp.directory.create.request", input },
      responseType: "channel.miniapp.directory.create.response",
    },
    {
      message: { type: "channel.miniapp.directory.update.request", id: "record", input },
      responseType: "channel.miniapp.directory.update.response",
    },
    {
      message: { type: "channel.miniapp.directory.delete.request", ids: ["record"] },
      responseType: "channel.miniapp.directory.delete.response",
    },
  ]);
});
