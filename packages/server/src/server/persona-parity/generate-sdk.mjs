import { build } from "esbuild";
import { writeFile, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
const root = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const result = await build({
  stdin: {
    contents: 'export { servePersonaProgram } from "../extension-compatibility/sdk/program.js";',
    resolveDir: root,
    sourcefile: "persona-sdk.ts",
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  write: false,
  minify: true,
  logLevel: "silent",
});
const notice =
  (await readFile(path.join(root, "../extension-compatibility/NOTICE.md"), "utf8")) +
  "\n## Zod\n\n" +
  (await readFile(path.join(path.dirname(require.resolve("zod/package.json")), "LICENSE"), "utf8"));
await writeFile(
  path.join(root, "sdk-bundle.json"),
  JSON.stringify({ source: result.outputFiles[0].text, notice }) + "\n",
);
