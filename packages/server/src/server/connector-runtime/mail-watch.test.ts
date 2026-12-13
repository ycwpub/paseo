import { expect, test } from "vitest";
import type { ManagedConnector } from "./configured-sources.js";
import { MailWatchLifecycle } from "./mail-watch.js";

test("start/stop fences an IDLE watch and records failure", async () => {
  let changes = 0;
  let aborted = false;
  const connector: ManagedConnector = {
    id: "mail",
    kind: "mail",
    account: "a",
    async watch(onChange, signal) {
      while (!signal.aborted) {
        await onChange();
        changes++;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      aborted = true;
    },
    async readPage() {
      return { events: [], cursor: "", hasMore: false };
    },
  };
  const lifecycle = new MailWatchLifecycle({
    connector,
    onChange: async () => {},
    pollIntervalMs: 1000,
  });
  expect(lifecycle.state).toBe("idle");
  lifecycle.start();
  expect(lifecycle.state).toBe("watching");
  expect(() => lifecycle.start()).toThrow(/already started/i);
  await new Promise((resolve) => setTimeout(resolve, 30));
  await lifecycle.stop();
  expect(lifecycle.state).toBe("stopped");
  expect(aborted).toBe(true);
  expect(changes).toBeGreaterThan(0);
});

test("polls readPage when the connector has no watch port", async () => {
  let pages = 0;
  const connector: ManagedConnector = {
    id: "mail",
    kind: "mail",
    account: "a",
    async readPage() {
      pages++;
      return { events: [], cursor: "", hasMore: false };
    },
  };
  let changes = 0;
  const lifecycle = new MailWatchLifecycle({
    connector,
    onChange: async () => {
      changes++;
    },
    pollIntervalMs: 1000,
  });
  lifecycle.start();
  await new Promise((resolve) => setTimeout(resolve, 30));
  await lifecycle.stop();
  expect(pages).toBe(1);
  expect(changes).toBe(1);
  expect(lifecycle.state).toBe("stopped");
});
