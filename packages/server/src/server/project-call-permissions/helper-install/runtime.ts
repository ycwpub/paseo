import * as pty from "node-pty";
import { detectDebianExternalProxyCapability } from "../debian-external-proxy-platform.js";
import { inspectLinuxHelper } from "./paths.js";
import { prepareLinuxHelperInstall } from "./installer.js";
import { HelperInstallService } from "./service.js";

export function createHelperInstallService(): HelperInstallService {
  return new HelperInstallService({
    supported: async () =>
      (await detectDebianExternalProxyCapability()).available &&
      (process.arch === "x64" || process.arch === "arm64") &&
      process.getuid?.() !== 0,
    inspect: () => inspectLinuxHelper(),
    prepare: (options) => prepareLinuxHelperInstall(options),
    spawn: (command, args, callbacks) => {
      let acceptsInput = false;
      const readyMarker = "PASEO_HELPER_AUTH_READY";
      let handshake = "";
      let resolveExit!: () => void;
      const exited = new Promise<void>((resolve) => {
        resolveExit = resolve;
      });
      // Fixed shell only disables echo then execs fixed sudo argv. Never an interactive shell.
      const child = pty.spawn(
        "/bin/sh",
        [
          "-c",
          '/bin/stty -echo || exit 1; printf PASEO_HELPER_AUTH_READY; exec "$@"',
          "paseo-helper-authorization",
          command,
          ...args,
        ],
        {
          cwd: "/",
          cols: 80,
          rows: 12,
          name: "xterm",
          env: { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", TERM: "xterm", LANG: "C.UTF-8" },
        },
      );
      child.onData((data) => {
        if (acceptsInput) {
          callbacks.onData(data);
          return;
        }
        handshake += data;
        const markerIndex = handshake.indexOf(readyMarker);
        if (markerIndex >= 0) {
          acceptsInput = true;
          callbacks.onData(
            handshake.slice(0, markerIndex) + handshake.slice(markerIndex + readyMarker.length),
          );
          handshake = "";
        } else {
          const outputLength = Math.max(0, handshake.length - readyMarker.length + 1);
          if (outputLength) callbacks.onData(handshake.slice(0, outputLength));
          handshake = handshake.slice(outputLength);
        }
      });
      child.onExit(({ exitCode }) => {
        if (handshake) callbacks.onData(handshake);
        handshake = "";
        resolveExit();
        callbacks.onExit(exitCode);
      });
      return {
        write: (data) => {
          if (acceptsInput) child.write(data);
        },
        resize: (cols, rows) => child.resize(cols, rows),
        // sudo forwards this signal to its command; no general-purpose terminal is registered.
        kill: () => {
          try {
            child.kill("SIGTERM");
          } catch {
            /* Exit event remains the authority. */
          }
          return exited;
        },
      };
    },
  });
}
