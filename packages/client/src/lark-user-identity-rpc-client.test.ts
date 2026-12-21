import { expect, it, vi } from "vitest";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";
import { LarkUserIdentityRpcClient } from "./lark-user-identity-rpc-client.js";

function delayedRequest(delay: number): FeatureRpcRequest {
  return ({ timeout, signal }) =>
    new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error("Request timed out")), timeout);
      const response = setTimeout(() => {
        clearTimeout(deadline);
        resolve({ requestId: "directory", accounts: [], modes: [], chats: [], error: null });
      }, delay);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(deadline);
          clearTimeout(response);
          reject(new Error("Request aborted"));
        },
        { once: true },
      );
    });
}

it("allows complete directory reads that take longer than one minute", async () => {
  vi.useFakeTimers();
  try {
    const client = new LarkUserIdentityRpcClient(delayedRequest(65_000));
    const result = expect(
      client.manage({ op: "chats", accountId: "account" }),
    ).resolves.toMatchObject({ error: null, chats: [] });
    await Promise.all([result, vi.advanceTimersByTimeAsync(65_000)]);
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

it("still aborts a directory request while waiting for its response", async () => {
  vi.useFakeTimers();
  try {
    const controller = new AbortController();
    const client = new LarkUserIdentityRpcClient(delayedRequest(65_000));
    const result = expect(
      client.manage(
        { op: "chats", accountId: "account" },
        {
          signal: controller.signal,
        },
      ),
    ).rejects.toThrow("Request aborted");
    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort();
    await result;
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

it("keeps ordinary account operations within the existing one minute deadline", async () => {
  vi.useFakeTimers();
  try {
    const client = new LarkUserIdentityRpcClient(delayedRequest(65_000));
    const result = expect(client.manage({ op: "list" })).rejects.toThrow("Request timed out");
    await vi.advanceTimersByTimeAsync(60_000);
    await result;
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});
it("bounds background directory start and polling calls to one minute", async () => {
  vi.useFakeTimers();
  try {
    const client = new LarkUserIdentityRpcClient(delayedRequest(65_000));
    const start = expect(
      client.manage({ op: "chats", accountId: "account", background: true }),
    ).rejects.toThrow("Request timed out");
    const poll = expect(
      client.manage({ op: "chats", accountId: "account", queryId: "query" }),
    ).rejects.toThrow("Request timed out");
    await vi.advanceTimersByTimeAsync(60_000);
    await Promise.all([start, poll]);
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

it("bounds stalled directory reads to fifteen minutes", async () => {
  vi.useFakeTimers();
  try {
    const client = new LarkUserIdentityRpcClient(delayedRequest(960_000));
    const result = expect(client.manage({ op: "chats", accountId: "account" })).rejects.toThrow(
      "Request timed out",
    );
    await Promise.all([result, vi.advanceTimersByTimeAsync(900_000)]);
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});
it("bounds direct group, contact searches and P2P chat lookups to twenty seconds", async () => {
  vi.useFakeTimers();
  try {
    const client = new LarkUserIdentityRpcClient(delayedRequest(30_000));
    const pending = expect(
      client.manage({ op: "chats", accountId: "account", query: "袁" }),
    ).rejects.toThrow("Request timed out");
    const contacts = expect(
      client.manage({ op: "user_search", accountId: "account", queries: ["梁蕊"] }),
    ).rejects.toThrow("Request timed out");
    const p2p = expect(
      client.manage({ op: "p2p_chat", accountId: "account", userId: "42" }),
    ).rejects.toThrow("Request timed out");
    await vi.advanceTimersByTimeAsync(20_000);
    await Promise.all([pending, contacts, p2p]);
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});
