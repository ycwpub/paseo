import { expect, it } from "vitest";
import { MacProjectOpenCodeAgentClient } from "./mac-opencode-client.js";
import {
  TestOpenCodeClient,
  TestOpenCodeHarness,
} from "../agent/providers/opencode/test-utils/test-opencode-harness.js";
import { createTestLogger } from "../../test-utils/test-logger.js";

it("starts a dedicated isolated server when adopting a child of an older unisolated server", async () => {
  const runtime = new TestOpenCodeHarness();
  const parentClient = new TestOpenCodeClient();
  parentClient.sessionCreateResponse = { data: { id: "mac-parent" } };
  runtime.enqueueClient(parentClient);
  runtime.enqueueClient(new TestOpenCodeClient());
  const client = new MacProjectOpenCodeAgentClient(createTestLogger(), undefined, {
    serverManager: runtime,
    createClient: runtime.createClient,
  });
  const parent = await client.createSession({ provider: "opencode", cwd: "/workspace/repo" });
  parentClient.emitEvent({
    type: "session.created",
    properties: { info: { id: "mac-child", parentID: "mac-parent", title: "child" } },
  });
  await Promise.resolve();
  await Promise.resolve();
  const env = {
    PASEO_PROJECT_NETWORK_ISOLATION: "1",
    PASEO_PROJECT_PROXY_TOKEN: "abcdefghijklmnop",
    PASEO_PROJECT_PROXY_PORT: "1234",
  };
  const child = await client.resumeSession(
    {
      provider: "opencode",
      sessionId: "mac-child",
      metadata: { cwd: "/workspace/repo" },
    },
    undefined,
    { env },
  );
  try {
    expect(runtime.acquisitions.map((entry) => entry.kind)).toEqual(["current", "dedicated"]);
    expect(runtime.acquisitions.at(-1)?.env).toEqual(env);
  } finally {
    await child.close();
    await parent.close();
  }
});

it("starts a dedicated recording server when adopting a child created before observation", async () => {
  const runtime = new TestOpenCodeHarness();
  const parentClient = new TestOpenCodeClient();
  parentClient.sessionCreateResponse = { data: { id: "observation-parent" } };
  runtime.enqueueClient(parentClient);
  runtime.enqueueClient(new TestOpenCodeClient());
  const client = new MacProjectOpenCodeAgentClient(createTestLogger(), undefined, {
    serverManager: runtime,
    createClient: runtime.createClient,
  });
  const parent = await client.createSession({ provider: "opencode", cwd: "/workspace/repo" });
  parentClient.emitEvent({
    type: "session.created",
    properties: {
      info: { id: "observation-child", parentID: "observation-parent", title: "child" },
    },
  });
  await Promise.resolve();
  await Promise.resolve();
  const env = { HTTP_PROXY: "http://paseo:abcdefghijklmnop@127.0.0.1:43123" };
  const child = await client.resumeSession(
    { provider: "opencode", sessionId: "observation-child", metadata: { cwd: "/workspace/repo" } },
    undefined,
    { env },
  );
  try {
    expect(runtime.acquisitions.map((entry) => entry.kind)).toEqual(["current", "dedicated"]);
    expect(runtime.acquisitions.at(-1)?.env).toEqual(env);
  } finally {
    await child.close();
    await parent.close();
  }
});
