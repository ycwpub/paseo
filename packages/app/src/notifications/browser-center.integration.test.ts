import { createServer, type Server } from "node:http";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { BrowserNotificationCenter, BrowserNotificationEvent } from "./browser-center";
import type { BrowserNotificationPreferences } from "./browser-preferences";
import type { sendOsNotification } from "../utils/os-notifications";

declare global {
  interface Window {
    notificationTest: {
      center: BrowserNotificationCenter;
      viewed: string[];
      preferences: BrowserNotificationPreferences;
      send: typeof sendOsNotification;
    };
    notificationCapture: {
      popups: {
        title: string;
        options: NotificationOptions;
        closed: boolean;
        click: () => void;
      }[];
      notes: number[];
      clicks: unknown[];
      grant?: () => void;
    };
  }
}

let server: Server;
let browser: Browser;
let origin: string;
beforeAll(async () => {
  const bundle = await build({
    stdin: {
      contents: `export { getBrowserNotificationCenter } from './browser-center';
        export { DEFAULT_BROWSER_NOTIFICATION_PREFERENCES } from './browser-preferences';
        export { sendOsNotification } from '../utils/os-notifications';`,
      resolveDir: new URL(".", import.meta.url).pathname,
    },
    bundle: true,
    format: "esm",
    write: false,
    loader: { ".png": "dataurl" },
    plugins: [
      {
        name: "browser-only-host-boundaries",
        setup(bundler) {
          bundler.onResolve(
            {
              filter: /^(expo-asset|@\/desktop\/host|@\/constants\/platform)$/,
            },
            ({ path }) => ({ path, namespace: "test-host" }),
          );
          const sources: Record<string, string> = {
            "expo-asset": "export const Asset = { fromModule: () => ({uri: undefined}) };",
            "@/desktop/host": "export const getDesktopHost = () => null;",
            "@/constants/platform": "export const isNative = false;",
          };
          bundler.onLoad({ filter: /.*/, namespace: "test-host" }, ({ path }) => ({
            contents: sources[path],
          }));
        },
      },
    ],
  });
  server = createServer((req, res) => {
    res.setHeader("Content-Type", req.url === "/center.mjs" ? "text/javascript" : "text/html");
    res.end(
      req.url === "/center.mjs"
        ? bundle.outputFiles[0].text
        : `<title>Paseo test</title><button>Focus</button><script type="module">
      import { getBrowserNotificationCenter, DEFAULT_BROWSER_NOTIFICATION_PREFERENCES, sendOsNotification } from '/center.mjs';
      const viewed = [];
      const preferences = {...DEFAULT_BROWSER_NOTIFICATION_PREFERENCES};
      const center = getBrowserNotificationCenter();
      window.notificationTest = { center, viewed, preferences, send: sendOsNotification };
      center.start({ getViewedSessions: () => viewed, getPreferences: () => preferences });
    </script>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server address");
  origin = `http://127.0.0.1:${address.port}`;
  // Headless Chromium reports every page as focused; headed tabs exercise actual focus events.
  browser = await chromium.launch({ headless: false });
}, 30_000);
afterAll(async () => {
  await browser?.close();
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function initialize(page: Page, fallback = false, storageBlocked = false) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  if (fallback)
    await page.addInitScript(() => Object.defineProperty(navigator, "locks", { value: undefined }));
  if (storageBlocked)
    await page.addInitScript(() =>
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new DOMException("Storage blocked", "SecurityError");
        },
      }),
    );
  // Capture browser side effects without sending an OS popup or playing audible audio.
  await page.addInitScript(() => {
    const capture: Window["notificationCapture"] = {
      popups: [],
      notes: [],
      clicks: [],
    };
    window.notificationCapture = capture;
    class TestNotification {
      static permission = "granted";
      static requestPermission = () =>
        new Promise<string>((resolve) => {
          capture.grant = () => {
            TestNotification.permission = "granted";
            resolve("granted");
          };
        });
      private item: Window["notificationCapture"]["popups"][number];
      constructor(title: string, options: NotificationOptions) {
        this.item = { title, options, closed: false, click: () => {} };
        capture.popups.push(this.item);
      }
      addEventListener(_type: string, listener: () => void) {
        this.item.click = listener;
      }
      close() {
        this.item.closed = true;
      }
    }
    class TestAudioContext {
      state = "running";
      currentTime = 0;
      destination = {};
      createOscillator() {
        return {
          type: "sine",
          frequency: {
            setValueAtTime: (value: number) => capture.notes.push(value),
          },
          connect() {},
          disconnect() {},
          start() {},
          stop() {},
          addEventListener() {},
        };
      }
      createGain() {
        return {
          gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect() {},
          disconnect() {},
        };
      }
    }
    Object.defineProperty(window, "Notification", { value: TestNotification });
    Object.defineProperty(window, "AudioContext", { value: TestAudioContext });
    window.addEventListener("paseo:web-notification-click", (item) =>
      capture.clicks.push((item as CustomEvent).detail),
    );
  });
  await page.goto(origin);
  await page.waitForFunction(() => Boolean(window.notificationTest));
}

const event: BrowserNotificationEvent = {
  eventId: "event-1",
  sessionKey: "host/agent/one",
  at: 123,
  reason: "finished",
  title: "Done",
};

it("persists per-session unread across reload and uses actual tab focus to clear title, not other sessions", async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await initialize(page);
    const foreground = await context.newPage();
    await initialize(foreground);
    await foreground.bringToFront();
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(false);
    await page.evaluate((item) => {
      window.notificationTest.center.record(item);
      window.notificationTest.center.record({
        ...item,
        eventId: "event-2",
        sessionKey: "host/agent/two",
      });
      window.notificationTest.center.record(item);
    }, event);
    expect(await page.title()).toBe("(2) Paseo test");
    await page.bringToFront();
    await page.locator("button").click();
    await expect.poll(() => page.title()).toBe("Paseo test");
    expect(
      await page.evaluate(() => Object.keys(window.notificationTest.center.getSnapshot())),
    ).toHaveLength(2);
    await page.evaluate(() => {
      window.notificationTest.viewed.push("host/agent/one");
      window.notificationTest.center.syncViewed();
    });
    expect(
      await page.evaluate(() => Object.keys(window.notificationTest.center.getSnapshot())),
    ).toEqual(["host/agent/two"]);
    await initialize(page);
    expect(
      await page.evaluate(() => Object.keys(window.notificationTest.center.getSnapshot())),
    ).toEqual(["host/agent/two"]);
    await page.evaluate((item) => window.notificationTest.center.record(item), event);
    expect(
      await page.evaluate(() => Object.keys(window.notificationTest.center.getSnapshot())),
    ).toEqual(["host/agent/two"]);
  } finally {
    await context.close();
  }
});

it.each([false, true])(
  "arbitrates simultaneous real tabs (storage fallback: %s) and synchronizes read clears",
  async (fallback) => {
    const context = await browser.newContext();
    try {
      const first = await context.newPage();
      const second = await context.newPage();
      await initialize(first, fallback);
      await initialize(second, fallback);
      const results = await Promise.all(
        [first, second].map((page) =>
          page.evaluate(async (item) => {
            window.notificationTest.center.record(item);
            return window.notificationTest.center.claim(item.eventId);
          }, event),
        ),
      );
      expect(results.filter(Boolean)).toHaveLength(1);
      await expect
        .poll(() =>
          first.evaluate(() => Object.keys(window.notificationTest.center.getSnapshot()).length),
        )
        .toBe(1);
      await first.evaluate(() => window.notificationTest.center.clearSession("host/agent/one"));
      await expect
        .poll(() =>
          second.evaluate(() => Object.keys(window.notificationTest.center.getSnapshot()).length),
        )
        .toBe(0);
      const next = { ...event, eventId: "later", at: 456 };
      await second.evaluate((item) => window.notificationTest.center.record(item), next);
      await expect
        .poll(() =>
          first.evaluate(() => Object.keys(window.notificationTest.center.getSnapshot()).length),
        )
        .toBe(1);
      await initialize(first, fallback);
      expect(
        await first.evaluate((item) => window.notificationTest.center.claim(item.eventId), event),
      ).toBe(false);
    } finally {
      await context.close();
    }
  },
);

it("retains application title changes, prunes only known sessions and restores title on cleanup", async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await initialize(page);
    const foreground = await context.newPage();
    await initialize(foreground);
    await foreground.bringToFront();
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(false);
    await page.evaluate((item) => window.notificationTest.center.record(item), event);
    await page.evaluate(() => {
      document.title = "Workspace - Paseo";
    });
    await expect.poll(() => page.title()).toBe("(1) Workspace - Paseo");
    await page.evaluate(() =>
      window.notificationTest.center.pruneSessions("host/agent/", new Set()),
    );
    await expect.poll(() => page.title()).toBe("Workspace - Paseo");
    await page.evaluate(() => window.notificationTest.center.stop());
    expect(await page.title()).toBe("Workspace - Paseo");
  } finally {
    await context.close();
  }
});

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])(
  "dispatches one popup and sound through the existing sender across real tabs (storage fallback: %s, blocked storage: %s)",
  async (fallback, storageBlocked) => {
    const context = await browser.newContext();
    try {
      const pages = [await context.newPage(), await context.newPage()];
      for (const page of pages) await initialize(page, fallback, storageBlocked);
      const foreground = await context.newPage();
      await foreground.goto("about:blank");
      await foreground.bringToFront();
      for (const page of pages)
        await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(false);
      const results = await Promise.all(
        pages.map((page) =>
          page.evaluate(
            (item) =>
              window.notificationTest.send({
                title: "Done",
                browserNotification: item,
                data: { serverId: "host", agentId: "one" },
              }),
            event,
          ),
        ),
      );
      expect(results.filter(Boolean)).toHaveLength(1);
      const captures = await Promise.all(
        pages.map((page) =>
          page.evaluate(() => ({
            popups: window.notificationCapture.popups.length,
            notes: window.notificationCapture.notes,
          })),
        ),
      );
      expect(captures.reduce((sum, item) => sum + item.popups, 0)).toBe(1);
      expect(captures.flatMap((item) => item.notes)).toEqual([659.25, 987.77]);
      const winner = pages[captures.findIndex((item) => item.popups === 1)];
      expect(await winner.evaluate(() => window.notificationCapture.popups[0].options.silent)).toBe(
        true,
      );
      await winner.evaluate(() => window.notificationCapture.popups[0].click());
      expect(await winner.evaluate(() => window.notificationCapture.popups[0].closed)).toBe(true);
      expect(await winner.evaluate(() => window.notificationCapture.clicks)).toEqual([
        { data: { serverId: "host", agentId: "one" } },
      ]);
      if (!storageBlocked)
        for (const page of pages)
          await expect
            .poll(() =>
              page.evaluate(() => Object.keys(window.notificationTest.center.getSnapshot()).length),
            )
            .toBe(0);
      else
        expect(await winner.evaluate(() => window.notificationTest.center.getSnapshot())).toEqual(
          {},
        );
      expect(
        await winner.evaluate(
          (item) =>
            window.notificationTest.send({
              title: "Done",
              browserNotification: item,
            }),
          event,
        ),
      ).toBe(false);
    } finally {
      await context.close();
    }
  },
);

it("does not show a pending popup after actual focus returns to the session being read", async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await initialize(page);
    const foreground = await context.newPage();
    await foreground.goto("about:blank");
    await foreground.bringToFront();
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(false);
    await page.evaluate((item) => {
      Object.assign(Notification, { permission: "default" });
      window.notificationTest.preferences.soundEnabled = false;
      void window.notificationTest.send({
        title: "Done",
        browserNotification: item,
      });
    }, event);
    await page.waitForFunction(() => Boolean(window.notificationCapture.grant));
    await page.evaluate(() => window.notificationTest.viewed.push("host/agent/one"));
    await page.bringToFront();
    await page.locator("button").click();
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
    await page.evaluate(() => window.notificationCapture.grant?.());
    expect(await page.evaluate(() => window.notificationCapture.popups)).toHaveLength(0);
    expect(await page.evaluate(() => window.notificationTest.center.getSnapshot())).toEqual({});
  } finally {
    await context.close();
  }
});

it("clears background title alerts when another tab clears browser storage", async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const foreground = await context.newPage();
    await initialize(page);
    await initialize(foreground);
    await foreground.bringToFront();
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(false);
    await page.evaluate((item) => window.notificationTest.center.record(item), event);
    expect(await page.title()).toBe("(1) Paseo test");
    await foreground.evaluate(() => localStorage.clear());
    await expect
      .poll(() => page.evaluate(() => window.notificationTest.center.getSnapshot()))
      .toEqual({});
    await expect.poll(() => page.title()).toBe("Paseo test");
  } finally {
    await context.close();
  }
});

it("does not discard a distinct session event that shares a read event's timestamp", async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await initialize(page);
    await page.evaluate((item) => {
      window.notificationTest.center.record(item);
      window.notificationTest.center.clearSession(item.sessionKey!);
      window.notificationTest.center.record({
        ...item,
        eventId: "same-time-new-event",
      });
    }, event);
    expect(
      await page.evaluate(() => Object.keys(window.notificationTest.center.getSnapshot())),
    ).toEqual([event.sessionKey]);
  } finally {
    await context.close();
  }
});
