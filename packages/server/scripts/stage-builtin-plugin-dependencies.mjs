import { access, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { stageBuiltinPluginDependencies } from "../dist/server/server/plugins/builtin/dependencies.js";

const source = new URL("../../../plugins/", import.meta.url);
const target = new URL("../dist/server/builtin-plugins/", import.meta.url);
for (const entry of await readdir(source, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const directory = new URL(`${entry.name}/`, source);
  if (
    !(await access(new URL("package.json", directory))
      .then(() => true)
      .catch(() => false))
  )
    continue;
  await stageBuiltinPluginDependencies(
    fileURLToPath(directory),
    fileURLToPath(new URL(`${entry.name}/`, target)),
  );
}
