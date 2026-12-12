import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { ProviderRegistration } from "@getpaseo/plugin/server/provider";
import { compileDirectoryPlugin } from "../../../packages/server/src/server/plugins/compiler-build.js";
import { evaluateBundle } from "../../../packages/server/src/server/plugins/bundle-evaluator.js";

test("real host validates the manifest, builds and evaluates the native contribution", async () => {
  const directory = fileURLToPath(new URL("..", import.meta.url));
  const built = await compileDirectoryPlugin(directory, "0.19.2", "herdr-provider");
  expect(built.manifest.id).toBe("herdr-provider");
  expect(built.clientBundle).toBeNull();
  if (!built.serverBundle) throw new Error("Missing server bundle");
  let provider: ProviderRegistration | undefined;
  const methods: string[] = [];
  const context = {
    registerProvider(value) {
      provider = value;
    },
    handle(contract) {
      methods.push(contract.name);
    },
  } satisfies Pick<PluginServerContext, "registerProvider" | "handle">;
  const cleanup = Reflect.apply(evaluateBundle(built.serverBundle), undefined, [context]);
  expect(provider?.id).toBe("herdr");
  expect(methods).toEqual(["managed.operation", "terminal.stream", "terminal"]);
  cleanup();
}, 20000);
