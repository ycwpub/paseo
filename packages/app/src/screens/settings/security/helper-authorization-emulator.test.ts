import { expect, test, vi } from "vitest";
const renderers = vi.hoisted(() => ({ web: () => null, native: () => null }));
vi.mock("@/components/terminal-emulator", () => ({ default: renderers.web }));
vi.mock("@/components/terminal-emulator-webview.native", () => ({ default: renderers.native }));

test("native authorization uses the live WebView renderer without the workspace replay gate", async () => {
  const native = await import("./helper-authorization-emulator.native");
  const web = await import("./helper-authorization-emulator");
  expect(native.default).toBe(renderers.native);
  expect(web.default).toBe(renderers.web);
});
