import { execFile } from "node:child_process";
import { createServer, type Server } from "node:net";
import { promisify } from "node:util";
import {
  createMacSeatbeltProfile,
  MAC_SEATBELT_EXECUTABLE,
} from "../../utils/mac-seatbelt-process.js";

const execFileAsync = promisify(execFile);

export interface MacSeatbeltCapability {
  available: boolean;
  reason: string;
}

export interface InspectMacSeatbeltCapabilityOptions {
  platform?: NodeJS.Platform;
  executable?: string;
}

// Check the kernel's enforcement, not only whether the profile compiles.
const PROBE_SCRIPT = `
const net = require("node:net");
function connect(port) {
  return new Promise(resolve => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.once("connect", () => { socket.destroy(); resolve("connected"); });
    socket.once("error", error => resolve(error.code));
    socket.setTimeout(1000, () => { socket.destroy(); resolve("timeout"); });
  });
}
(async () => {
  if (await connect(Number(process.argv[1])) !== "connected") process.exit(1);
  if (await connect(Number(process.argv[2])) !== "EPERM") process.exit(2);
  process.stdout.write("paseo-seatbelt-ready");
})().catch(() => process.exit(3));
`;

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing Seatbelt probe port");
  return address.port;
}

export async function inspectMacSeatbeltCapability(
  options: InspectMacSeatbeltCapabilityOptions = {},
): Promise<MacSeatbeltCapability> {
  if ((options.platform ?? process.platform) !== "darwin") {
    return { available: false, reason: "Seatbelt 网络隔离仅支持 macOS" };
  }
  const allowed = createServer((socket) => socket.end());
  const denied = createServer((socket) => socket.end());
  try {
    const allowedPort = await listen(allowed);
    const deniedPort = await listen(denied);
    const { stdout } = await execFileAsync(
      options.executable ?? MAC_SEATBELT_EXECUTABLE,
      [
        "-p",
        createMacSeatbeltProfile(allowedPort),
        process.execPath,
        "-e",
        PROBE_SCRIPT,
        String(allowedPort),
        String(deniedPort),
      ],
      {
        timeout: 3000,
        maxBuffer: 4096,
        env: { PATH: "/usr/bin:/bin", ELECTRON_RUN_AS_NODE: "1" },
      },
    );
    if (stdout !== "paseo-seatbelt-ready") throw new Error("Seatbelt probe failed");
    return { available: true, reason: "" };
  } catch {
    return {
      available: false,
      reason: "macOS Seatbelt 网络隔离自检失败；已阻止开启代理和启动受限任务",
    };
  } finally {
    allowed.close();
    denied.close();
  }
}
