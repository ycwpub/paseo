import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

test("the client relay transport bundles without Node server dependencies", async () => {
  const result = await build({
    entryPoints: [
      fileURLToPath(
        new URL("../../client/dist/daemon-client-relay-e2ee-transport.js", import.meta.url),
      ),
    ],
    bundle: true,
    platform: "browser",
    format: "esm",
    write: false,
    metafile: true,
    logLevel: "silent",
  });

  const inputs = Object.keys(result.metafile!.inputs).map((input) => path.basename(input));
  expect(inputs).toContain("secure-channel.js");
  expect(inputs).not.toContain("local-server.js");
});
