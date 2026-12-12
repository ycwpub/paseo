import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { RuntimeService } from "./service.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function service() {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-runtime-"));
  roots.push(root);
  return { root, runtime: new RuntimeService(root) };
}
test("metrics use the first token and token-generation interval, never invent absent token counts", async () => {
  const { runtime, root } = await service();
  runtime.begin("a", "t", 1000);
  runtime.firstToken("a", "t", 1500);
  runtime.firstToken("a", "t", 1700);
  await runtime.finish("a", "t", 3500, 100);
  const metric = (await new RuntimeService(root).state()).metrics[0];
  expect(metric?.ttftMs).toBe(500);
  expect(metric?.tokensPerSecond).toBe(50);
  runtime.begin("b", null, 2000);
  await runtime.finish("b", null, 3000, undefined);
  expect((await runtime.state()).metrics[1]?.tokensPerSecond).toBeNull();
});
test("deferred options survive restart; failed application remains visible and a later success removes it", async () => {
  const { runtime, root } = await service();
  await runtime.defer("a", { model: "next" });
  const reloaded = new RuntimeService(root);
  await expect(
    reloaded.applyDeferred("a", async () => {
      throw new Error("unsupported model");
    }),
  ).rejects.toThrow("unsupported model");
  expect((await reloaded.state()).deferred[0]?.error).toBe("unsupported model");
  let applied: unknown;
  await reloaded.applyDeferred("a", async (options) => {
    applied = options;
  });
  expect(applied).toEqual({ model: "next" });
  expect((await reloaded.state()).deferred).toEqual([]);
});
