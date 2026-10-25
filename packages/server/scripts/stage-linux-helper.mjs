import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const serverRoot = fileURLToPath(new URL("../", import.meta.url));

export async function stageLinuxHelperResources(
  destinationDirectory = path.join(
    serverRoot,
    "dist/server/server/project-call-permissions/helper-install/resources",
  ),
) {
  await mkdir(destinationDirectory, { recursive: true });
  await copyFile(
    new URL("../../desktop/native/network-helper/linux/paseo-network-helper.c", import.meta.url),
    path.join(destinationDirectory, "paseo-network-helper.c"),
  );
  await copyFile(
    new URL(
      "../src/server/project-call-permissions/helper-install/resources/install-helper.py",
      import.meta.url,
    ),
    path.join(destinationDirectory, "install-helper.py"),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await stageLinuxHelperResources();
}
