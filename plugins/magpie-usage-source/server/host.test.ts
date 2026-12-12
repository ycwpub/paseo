import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { UsageSourceRegistration } from "@getpaseo/plugin/server/usage";
import { compileDirectoryPlugin } from "../../../packages/server/src/server/plugins/compiler-build.js";
import { evaluateBundle } from "../../../packages/server/src/server/plugins/bundle-evaluator.js";

test("real host validates, bundles and evaluates the Magpie contribution and parsers", async () => {
  const directory = fileURLToPath(new URL("..", import.meta.url));
  const built = await compileDirectoryPlugin(directory, "0.19.2", "magpie-usage-source");
  expect(built.manifest.id).toBe("magpie-usage-source");
  expect(built.clientBundle).toBeNull();
  if (!built.serverBundle) throw new Error("Missing server bundle");
  let source: UsageSourceRegistration | undefined;
  const context = {
    registerUsageSource(value) {
      source = value;
    },
  } satisfies Pick<PluginServerContext, "registerUsageSource">;
  const cleanup = Reflect.apply(evaluateBundle(built.serverBundle), undefined, [context]);
  expect(source?.id).toBe("magpie");
  expect(
    source?.input.safeParse({
      origin: "http://localhost:1",
      credential: "handle",
    }).success,
  ).toBe(true);
  cleanup();
}, 20000);
