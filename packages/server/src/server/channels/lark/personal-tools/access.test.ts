import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { issueAgentLocalIdentityCredential } from "../../../agent/agent-local-identity.js";
import { LarkPersonalToolAccess } from "./access.js";
import { personalToolManifest } from "./schemas.js";

const homes: string[] = [];
const accessors: LarkPersonalToolAccess[] = [];
afterEach(async () => {
  await Promise.all(accessors.splice(0).map((a) => a.close()));
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
async function setup() {
  const home = await mkdtemp(path.join(os.tmpdir(), "paseo-personal-access-"));
  homes.push(home);
  const deliver = vi.fn(async () => ({ messageId: "456" }));
  const prepare = vi.fn(async () => ({ recheck() {}, deliver }));
  let enabled = true;
  let exists = true;
  const catalogCall = vi.fn(async () => ({ structuredContent: [{ id: "me" }], content: [] }));
  const access = new LarkPersonalToolAccess(
    home,
    {
      accounts: async () => [{ id: "me" }],
      chats: async () => [],
      contacts: async () => [],
      prepare,
    },
    {
      enabled: () => enabled,
      agentExists: () => exists,
      catalog: () => ({
        tools: new Map(personalToolManifest.map((tool) => [tool.name, {} as never])),
        getTool: () => undefined,
        executeTool: catalogCall,
      }),
    },
  );
  accessors.push(access);
  await access.initialize();
  await access.start();
  const url = JSON.parse(
    await readFile(path.join(home, "channels/lark-personal-tools/endpoint.json"), "utf8"),
  ).url;
  const token = JSON.parse(
    await readFile(path.join(home, "channels/lark-personal-tools/token.json"), "utf8"),
  ).token;
  const call = async (
    credential: string,
    method: string,
    params: Record<string, unknown> = {},
    agentId?: string,
  ) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${credential}` },
      body: JSON.stringify({ agentId, method, params }),
    });
    return { status: response.status, body: await response.json() };
  };
  return {
    access,
    home,
    token,
    call,
    deliver,
    prepare,
    catalogCall,
    disable: () => {
      enabled = false;
    },
    removeAgent: () => {
      exists = false;
    },
  };
}
it("routes external calls to durable personal delivery", async () => {
  const { token, call, deliver } = await setup();
  const query = {
    accountId: "me",
    accountVersion: 1,
    chatId: "123",
    text: "Hello",
    requestId: "req",
  };
  expect((await call(token, "send", query)).body.result).toMatchObject({
    status: "sent",
    messageId: "456",
  });
  expect((await call(token, "send", query)).body.result).toMatchObject({ status: "sent" });
  expect(deliver).toHaveBeenCalledTimes(1);
});
it("authenticates ordinary native agents and applies their catalog policy", async () => {
  const { home, call, catalogCall, removeAgent } = await setup();
  const credential = await issueAgentLocalIdentityCredential(home, "ordinary");
  expect((await call(credential, "accounts", {}, "ordinary")).body.result).toEqual([{ id: "me" }]);
  expect(catalogCall).toHaveBeenCalledWith("lark_personal_accounts", {});
  expect((await call(credential, "accounts", {}, "other")).status).toBe(403);
  removeAgent();
  expect((await call(credential, "accounts", {}, "ordinary")).status).toBe(403);
});
it("blocks external access when host tools or network policy disallow it", async () => {
  const { token, call, disable, deliver } = await setup();
  disable();
  expect((await call(token, "accounts")).status).toBe(503);
  expect(deliver).not.toHaveBeenCalled();
});
it("rechecks live policy immediately before network submission", async () => {
  const { token, call, disable, prepare, deliver } = await setup();
  const original = prepare.getMockImplementation()!;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let proceed!: () => void;
  const gate = new Promise<void>((resolve) => {
    proceed = resolve;
  });
  prepare.mockImplementationOnce(async () => {
    entered();
    await gate;
    return original();
  });
  const pending = call(token, "send", {
    accountId: "me",
    accountVersion: 1,
    chatId: "123",
    text: "Hello",
    requestId: "req",
  });
  await started;
  disable();
  proceed();
  expect((await pending).body.result).toMatchObject({ status: "failed" });
  expect(deliver).not.toHaveBeenCalled();
});
