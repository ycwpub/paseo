import { expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { build } from "esbuild";
import { runInNewContext } from "node:vm";
import { webcrypto, verify, createPublicKey } from "node:crypto";
import path from "node:path";
import { renderExtensionView, type ViewElement } from "./view-renderer.js";

it("renders declarative UI as DOM text and serializes scoped actions", async () => {
  const dom = new JSDOM();
  let resolve!: () => void;
  let calls = 0;
  const root = renderExtensionView(
    {
      kind: "column",
      children: [
        { kind: "text", text: "<script>steal()</script>" },
        {
          kind: "button",
          text: "Run",
          action: { contribution: "ui:panel", method: "ui.view" },
        },
      ],
    },
    {
      createElement: (tag) => dom.window.document.createElement(tag) as unknown as ViewElement,
    },
    async (contribution, method) => {
      expect(contribution).toBe("ui:panel");
      expect(method).toBe("ui.view");
      calls++;
      await new Promise<void>((r) => {
        resolve = r;
      });
    },
    (error) => {
      throw error;
    },
  ) as unknown as HTMLElement;
  expect(root.querySelector("script")).toBeNull();
  expect(root.textContent).toContain("<script>");
  const button = root.querySelector("button")!;
  button.click();
  button.click();
  expect(calls).toBe(1);
  expect(button.getAttribute("aria-busy")).toBe("true");
  resolve();
  await new Promise((r) => setTimeout(r, 0));
  expect(button.getAttribute("aria-busy")).toBe("false");
  dom.window.close();
});
it("produces a real browser-WebCrypto Ed25519 proof and rejects altered pairing identity", async () => {
  const file = path.resolve("src/server/extension-compatibility/mv3/client.js");
  const output = await build({
    entryPoints: [file],
    bundle: true,
    format: "cjs",
    platform: "browser",
    write: false,
    logLevel: "silent",
  });
  const module = {
    exports: {} as {
      validateOffer: (s: string) => unknown;
      pairingProof: (offer: unknown) => Promise<{ publicKey: string; signature: string }>;
    },
  };
  runInNewContext(output.outputFiles[0]!.text, {
    module,
    exports: module.exports,
    URL,
    Date,
    crypto: webcrypto,
    TextEncoder,
    Uint8Array,
    btoa,
  });
  const id = "offer";
  const expires = Date.now() + 100000;
  const tlsPin = `sha256:${"a".repeat(64)}`;
  const offer = {
    id,
    expires,
    tlsPin,
    endpoint: "https://example.com",
    secret: "a".repeat(43),
    challenge: JSON.stringify({
      id,
      expires,
      tlsPin,
      endpoint: "https://example.com",
    }),
  };
  const parsed = module.exports.validateOffer(JSON.stringify(offer));
  const proof = await module.exports.pairingProof(parsed);
  expect(
    verify(
      null,
      Buffer.from(offer.challenge),
      createPublicKey({
        key: Buffer.from(proof.publicKey, "base64"),
        type: "spki",
        format: "der",
      }),
      Buffer.from(proof.signature, "base64"),
    ),
  ).toBe(true);
  expect(() =>
    module.exports.validateOffer(JSON.stringify({ ...offer, endpoint: "https://evil.example" })),
  ).toThrow();
});
it("keeps a browser worker's lost-send attempt durable and uses receipt lookup instead of a second send", async () => {
  const output = await build({
    entryPoints: [path.resolve("src/server/extension-compatibility/mv3/worker.js")],
    bundle: true,
    format: "iife",
    platform: "browser",
    write: false,
    logLevel: "silent",
  });
  let listener!: (
    message: unknown,
    sender: unknown,
    reply: (result: { ok: boolean; result: unknown; error?: string }) => void,
  ) => boolean;
  let sends = 0;
  let receiptState = "unknown";
  const state: Record<string, unknown> = {
    connection: { endpoint: "https://example.com", token: "token" },
    drafts: [
      {
        id: "one",
        url: "https://example.com/",
        title: "Page",
        selection: "text",
        annotation: "",
        at: Date.now(),
      },
    ],
    attempt: null,
  };
  const chrome = {
    runtime: {
      id: "extension",
      getURL: (file: string) => `chrome-extension://extension/${file}`,
      onMessage: {
        addListener: (fn: typeof listener) => {
          listener = fn;
        },
      },
    },
    storage: {
      local: {
        get: async () => structuredClone(state),
        set: async (input: Record<string, unknown>) => {
          Object.assign(state, input);
        },
      },
    },
  };
  runInNewContext(output.outputFiles[0]!.text, {
    chrome,
    crypto: webcrypto,
    URL,
    Date,
    TextEncoder,
    Uint8Array,
    btoa,
    AbortSignal,
    fetch: async (url: string) => {
      if (url.endsWith("/send")) {
        sends++;
        throw new Error("lost response");
      }
      return {
        ok: true,
        text: async () => JSON.stringify(url.endsWith("/receipt") ? { state: receiptState } : null),
      };
    },
  });
  const request = (type: string) =>
    new Promise<{ ok: boolean; result: unknown }>((resolve) =>
      listener(
        { type, destination: "session" },
        { id: "extension", url: chrome.runtime.getURL("popup.html") },
        resolve,
      ),
    );
  expect((await request("send")).ok).toBe(false);
  expect(state.attempt).toBeTruthy();
  expect((await request("send")).ok).toBe(true);
  expect(sends).toBe(1);
  expect(state.attempt).toBeTruthy();
  receiptState = "completed";
  await request("receipt");
  expect(state.attempt).toBeNull();
  expect(state.drafts).toEqual([]);
});
