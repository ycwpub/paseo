import { chmod, mkdir } from "node:fs/promises";
import { PRIVATE_DIRECTORY_MODE } from "./private-files.js";

export async function ensurePrivateDirectoryAsync(directoryPath: string): Promise<void> {
  await mkdir(directoryPath, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  if (process.platform !== "win32") {
    await chmod(directoryPath, PRIVATE_DIRECTORY_MODE).catch(() => {});
  }
}
