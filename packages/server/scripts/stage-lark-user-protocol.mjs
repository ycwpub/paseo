import { copyFile, mkdir } from "node:fs/promises";
const source = new URL("../src/server/channels/lark/user-session/protocol/", import.meta.url);
const target = new URL(
  "../dist/server/server/channels/lark/user-session/protocol/",
  import.meta.url,
);
await mkdir(target, { recursive: true });
for (const file of ["lark.proto", "LICENSE", "README.md"])
  await copyFile(new URL(file, source), new URL(file, target));
