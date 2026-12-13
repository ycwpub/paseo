import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { chromium } from "playwright";

test(
  "real DOM picker navigates relatives, retains multi-selection, crops pixels, and cancels",
  { timeout: 30000 },
  async () => {
    const extension = path.dirname(fileURLToPath(import.meta.url));
    const browser = await chromium.launch({ channel: "chromium", headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
      page.setDefaultTimeout(5000);
      await page.setContent(
        '<main style="padding:40px"><section><p id="first">First element</p><p id="second">Second element</p></section></main>',
      );
      const script = readFileSync(path.join(extension, "picker.js"), "utf8");
      const picking = page.evaluate(script);
      void picking.catch(() => {});
      await page.locator("#paseo-capture-picker").waitFor();
      await page.locator("#first").click();
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("ArrowDown");
      await page.locator("#second").click({ modifiers: ["Shift"] });
      await page.keyboard.press("Enter");
      const capture = await picking;
      assert.equal(capture.annotations.length, 2);
      assert.deepEqual(
        capture.annotations.map((a) => a.text),
        ["First element", "Second element"],
      );
      assert.ok(capture.crop.width > 0 && capture.crop.height > 0);
      assert.equal(await page.locator("#paseo-capture-picker").count(), 0);
      const image = (await page.screenshot({ type: "jpeg" })).toString("base64");
      const cropModule = readFileSync(path.join(extension, "crop.js"), "utf8");
      const cropped = await page.evaluate(
        async ({ source, data, rect, viewport }) => {
          const { cropScreenshot } = await import(
            URL.createObjectURL(new Blob([source], { type: "text/javascript" }))
          );
          return cropScreenshot(`data:image/jpeg;base64,${data}`, rect, viewport);
        },
        { source: cropModule, data: image, rect: capture.crop, viewport: capture.viewport },
      );
      assert.ok(cropped.data.length < image.length);
      assert.ok(cropped.width > 0 && cropped.width < 800);
      const cancelled = page.evaluate(script);
      void cancelled.catch(() => {});
      await page.locator("#paseo-capture-picker").waitFor();
      await page.keyboard.press("Escape");
      assert.equal(await cancelled, null);
      const region = page.evaluate(script);
      void region.catch(() => {});
      await page.locator("#paseo-capture-picker").waitFor();
      await page.getByRole("button", { name: "Region" }).click();
      await page.mouse.move(100, 100);
      await page.mouse.down();
      await page.mouse.move(200, 150);
      await page.mouse.up();
      await page.keyboard.press("Enter");
      assert.deepEqual((await region).crop, { x: 100, y: 100, width: 100, height: 50 });
    } finally {
      await browser.close();
    }
  },
);

test(
  "real MV3 worker pairs through popup, retains failed batch on browser restart, and accepts only matching receipts",
  { timeout: 60000 },
  async () => {
    const extension = path.dirname(fileURLToPath(import.meta.url));
    const profile = mkdtempSync(path.join(tmpdir(), "paseo-mv3-"));
    let fail = true;
    const batches = [];
    const server = createServer(async (req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url.startsWith("/page")) {
        res.setHeader("Content-Type", "text/html");
        return res.end('<title>Test article</title><p id="quote">Selected original text</p>');
      }
      if (!req.url.startsWith("/api/connector-runtime/")) {
        res.statusCode = 404;
        return res.end("{}");
      }
      if (req.url.includes("/pairing/")) {
        if (req.url.endsWith("/start"))
          return res.end(
            JSON.stringify({
              id: "public",
              secret: "private-browser-challenge",
              expiresAt: Date.now() + 60000,
              authorizationUrl: `${endpoint}/authorize?request=public`,
              qr: { rows: ["10", "01"] },
            }),
          );
        let body = "";
        for await (const chunk of req) body += chunk;
        const proof = JSON.parse(body);
        assert.equal(proof.secret, "private-browser-challenge");
        return res.end(
          JSON.stringify(
            req.url.endsWith("/confirm")
              ? { state: "approved", token: "test-offer" }
              : { state: "confirm" },
          ),
        );
      }
      assert.equal(req.headers.authorization, "Bearer test-offer");
      if (req.url.endsWith("/identity"))
        return res.end(
          JSON.stringify({
            ownerId: "owner",
            scopeId: "scope",
            capability: "connector_browser_v1",
          }),
        );
      let data = "";
      for await (const chunk of req) data += chunk;
      const batch = JSON.parse(data);
      batches.push(batch);
      if (fail) {
        res.statusCode = 503;
        return res.end("{}");
      }
      res.end(
        JSON.stringify({
          batchId: batch.batchId,
          status: "committed",
          draftIds: batch.drafts.map((draft) => draft.id),
          committedAt: 1,
        }),
      );
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const endpoint = `http://127.0.0.1:${server.address().port}`;
    const launch = () =>
      chromium.launchPersistentContext(profile, {
        channel: "chromium",
        headless: true,
        args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
      });
    let browser;
    try {
      browser = await launch();
      const worker = browser.serviceWorkers()[0] ?? (await browser.waitForEvent("serviceworker"));
      const id = new URL(worker.url()).hostname;
      assert.equal(worker.url(), `chrome-extension://${id}/worker.js`);
      const popup = await browser.newPage();
      await popup.goto(`chrome-extension://${id}/popup.html`);
      await popup.locator("#endpoint").fill(endpoint);
      await popup.locator("#token").fill("test-offer");
      await popup.locator("#pair button").click();
      await popup
        .waitForFunction(
          () => document.querySelector("#identity").textContent.includes("owner / scope"),
          null,
          { timeout: 5000 },
        )
        .catch(async (error) => {
          throw new Error(`${error.message}: ${await popup.locator("#status").textContent()}`);
        });
      const page = await browser.newPage();
      await page.goto(`${endpoint}/page?private=1`);
      await page.evaluate(() => {
        const range = document.createRange();
        range.selectNodeContents(document.querySelector("#quote"));
        getSelection().removeAllRanges();
        getSelection().addRange(range);
      });
      const selected = await page.evaluate(
        readFileSync(path.join(extension, "content.js"), "utf8"),
      );
      assert.equal(selected.quote, "Selected original text");
      assert.ok(selected.annotation.rect.width > 0);
      // Seed through the real extension storage API; this is not a toolbar gesture test.
      await popup.evaluate(
        async ({ selected: capture }) => {
          const { CaptureQueue } = await import("./core.js");
          const queue = new CaptureQueue({
            get: async () => (await chrome.storage.local.get("captureQueue")).captureQueue,
            set: async (value) => chrome.storage.local.set({ captureQueue: value }),
          });
          await queue.add({ ...capture, id: "draft", note: "browser note", createdAt: 1 });
        },
        { selected },
      );
      await popup.bringToFront();
      await popup.locator("#flush").click();
      await popup.waitForFunction(() =>
        document.querySelector("#status").textContent.includes("503"),
      );
      await browser.close();
      browser = await launch();
      const popup2 = await browser.newPage();
      await popup2.goto(`chrome-extension://${id}/popup.html`);
      await popup2.waitForFunction(() => document.querySelector("#drafts").children.length === 1);
      fail = false;
      await popup2.locator("#flush").click();
      await popup2.waitForFunction(() =>
        document.querySelector("#status").textContent.startsWith("Committed 1 drafts"),
      );
      assert.deepEqual(batches[1], batches[0]);
      assert.equal(await popup2.locator("#drafts li").count(), 0);
      await popup2.locator("#endpoint").fill(endpoint);
      await popup2.locator("#start-pairing").click();
      await popup2.locator("#qr svg").waitFor();
      assert.ok(!(await popup2.content()).includes("private-browser-challenge"));
      assert.equal(
        await popup2.locator("#authorize").getAttribute("href"),
        `${endpoint}/authorize?request=public`,
      );
      await popup2.locator("#number").fill("123456");
      await popup2.locator("#confirm-pairing").click();
      await popup2.waitForFunction(() => document.querySelector("#login").hidden);
      const hostile = await browser.newPage();
      await hostile.goto(`${endpoint}/page`);
      const access = await popup2.evaluate(async () => {
        const tabs = await chrome.tabs.query({});
        const tab = tabs.find((t) => t.url?.includes("/page"));
        return (
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: async () => {
              let result;
              try {
                result = await chrome.runtime.sendMessage({ action: "unpair" });
              } catch {
                result = null;
              }
              let stored;
              try {
                stored = await chrome.storage.local.get("captureQueue");
              } catch {
                stored = null;
              }
              return { result, stored };
            },
          })
        )[0].result;
      });
      assert.ok(!access.result?.ok);
      assert.ok(!JSON.stringify(access).includes("test-offer"));
      await popup2.bringToFront();
      assert.ok((await popup2.locator("#identity").textContent()).includes("owner / scope"));
    } finally {
      await browser?.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      rmSync(profile, { recursive: true, force: true });
    }
  },
);
