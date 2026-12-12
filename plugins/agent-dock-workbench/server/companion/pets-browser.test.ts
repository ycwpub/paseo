import { build } from "esbuild";
import { chromium } from "playwright";
import { expect, test } from "vitest";

test.runIf(process.env.PASEO_PETS_BROWSER === "1")(
  "Chromium uses real pointer capture, hover, keyboard and persisted position",
  async () => {
    const bundle = await build({
      stdin: {
        contents: `import { createElement } from 'react'; import { createRoot } from 'react-dom/client'; import { WebPetFloat } from './agent-dock-workbench/client/web.ts';
      createRoot(document.getElementById('root')).render(createElement(WebPetFloat, {hostId:'browser',label:'Pet',bubble:'Waiting for your decision',onPress:()=>document.getElementById('chat').textContent='Native chat opened'}, createElement('span',{},'Milo')));`,
        resolveDir: process.cwd(),
        loader: "ts",
      },
      bundle: true,
      write: false,
      format: "iife",
      platform: "browser",
      define: { "process.env.NODE_ENV": '"production"' },
    });
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 900, height: 650 } });
      await page.route("http://pets.test/**", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<div id="root"></div><div id="chat"></div><script>${bundle.outputFiles[0].text}</script>`,
        }),
      );
      await page.goto("http://pets.test/");
      const sprite = page.getByRole("button", { name: "Pet", exact: true });
      await sprite.waitFor();
      await sprite.hover();
      expect(await page.getByRole("status").textContent()).toBe("Waiting for your decision");
      const before = await sprite.boundingBox();
      if (!before) throw new Error("Missing sprite bounds");
      await page.mouse.move(before.x + 40, before.y + 40);
      await page.mouse.down();
      await page.mouse.move(330, 210, { steps: 6 });
      expect(await page.getByTestId("pet-float").getAttribute("data-dragging")).toBe("true");
      await page.mouse.up();
      expect(await page.locator("#chat").textContent()).toBe("");
      const moved = await sprite.boundingBox();
      if (!moved) throw new Error("Missing moved bounds");
      expect(moved.x).toBeLessThan(before.x);
      await page.reload();
      await sprite.waitFor();
      expect((await sprite.boundingBox())?.x).toBe(moved.x);
      await sprite.click();
      expect(await page.locator("#chat").textContent()).toBe("Native chat opened");
      await page.reload();
      await sprite.waitFor();
      await sprite.focus();
      await page.keyboard.press("ArrowLeft");
      expect((await sprite.boundingBox())!.x).toBe(moved.x - 16);
      await page.keyboard.press("Enter");
      expect(await page.locator("#chat").textContent()).toBe("Native chat opened");
      await page.setViewportSize({ width: 200, height: 220 });
      await expect.poll(async () => (await sprite.boundingBox())!.x).toBeLessThanOrEqual(84);
      await expect.poll(async () => (await sprite.boundingBox())!.y).toBeLessThanOrEqual(104);
    } finally {
      await browser.close();
    }
  },
  30_000,
);
