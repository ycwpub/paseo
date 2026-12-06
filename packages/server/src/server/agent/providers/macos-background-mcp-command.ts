import { chmod, copyFile, access, mkdir, rename, rm, stat } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";

import { resolvePaseoHome } from "../../paseo-home.js";

const CODEX_NODE_REPL_SUFFIX = path.join(
  "Codex.app",
  "Contents",
  "Resources",
  "cua_node",
  "bin",
  "node_repl",
);

export async function resolveBackgroundMcpCommand(command: string): Promise<string> {
  if (
    process.platform !== "darwin" ||
    !path.isAbsolute(command) ||
    !command.endsWith(CODEX_NODE_REPL_SUFFIX)
  ) {
    return command;
  }

  try {
    const source = await stat(command);
    if (!source.isFile()) {
      return command;
    }

    const cacheKey = createHash("sha256")
      .update(command)
      .update("\0")
      .update(String(source.size))
      .update("\0")
      .update(String(source.mtimeMs))
      .digest("hex")
      .slice(0, 24);
    const cacheDirectory = path.join(
      resolvePaseoHome(),
      "cache",
      "mcp-background-executables",
      cacheKey,
    );
    const cachedCommand = path.join(cacheDirectory, path.basename(command));
    if (
      await access(cachedCommand).then(
        () => true,
        () => false,
      )
    ) {
      return cachedCommand;
    }

    await mkdir(cacheDirectory, { recursive: true, mode: 0o700 });
    const temporaryCommand = `${cachedCommand}.tmp-${process.pid}-${randomUUID()}`;
    try {
      await copyFile(command, temporaryCommand);
      await chmod(temporaryCommand, 0o700);
      await rename(temporaryCommand, cachedCommand);
    } finally {
      await rm(temporaryCommand, { force: true });
    }
    return cachedCommand;
  } catch {
    // Preserving the original command is safer than disabling an MCP server
    // when its background copy cannot be prepared.
    return command;
  }
}
