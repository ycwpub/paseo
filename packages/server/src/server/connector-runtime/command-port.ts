import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";

/** The parent authorizes the machine and supplies a fixed SSH command, never payload-supplied shell. */
export interface AuthorizedCommandPort {
  call(method: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
}
export function createAuthorizedCommandPort(options: {
  authorize: () => boolean;
  command: (method: string, args: Record<string, unknown>) => { file: string; args: string[] };
}): AuthorizedCommandPort {
  return {
    async call(method, args, signal) {
      signal?.throwIfAborted();
      if (!options.authorize()) throw new Error("Remote machine authorization revoked");
      const command = options.command(method, args);
      const { stdout } = await promisify(execFile)(command.file, command.args, {
        timeout: 15000,
        maxBuffer: 8 * 1024 * 1024,
        signal,
        shell: false,
      });
      signal?.throwIfAborted();
      if (!options.authorize()) throw new Error("Remote machine authorization revoked");
      return z.json().parse(JSON.parse(stdout));
    },
  };
}
