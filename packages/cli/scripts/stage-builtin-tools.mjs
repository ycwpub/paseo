import { copyFile, mkdir } from "node:fs/promises";

const destination = new URL("../dist/commands/tool/", import.meta.url);
await mkdir(destination, { recursive: true });
await copyFile(
  new URL("../src/commands/tool/pull_master.py", import.meta.url),
  new URL("pull_master.py", destination),
);
