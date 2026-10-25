import { createServer } from "node:net";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { execCommand, spawnProcess } from "./spawn.js";

const servers: ReturnType<typeof createServer>[] = [];
const directories: string[] = [];

async function target(host = "127.0.0.1") {
  const server = createServer((socket) => socket.end());
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing target port");
  return address.port;
}

function environment(port: number) {
  return {
    PASEO_PROJECT_NETWORK_ISOLATION: "1",
    PASEO_PROJECT_PROXY_PORT: String(port),
    PASEO_PROJECT_PROXY_TOKEN: "abcdefghijklmnop",
  };
}

afterEach(async () => {
  for (const server of servers.splice(0)) server.close();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

describe.skipIf(process.platform !== "darwin")("real macOS Seatbelt network enforcement", () => {
  it("denies Mach lookup of a real system service that is available outside the sandbox", async () => {
    const script = `
import ctypes
lib=ctypes.CDLL("/usr/lib/libSystem.B.dylib")
port=ctypes.c_uint.in_dll(lib,"bootstrap_port").value
out=ctypes.c_uint()
print(lib.bootstrap_look_up(port,b"com.apple.cfprefsd.agent",ctypes.byref(out)))
`;
    const args = ["-c", script];
    const baseline = await promisify(execFile)("/usr/bin/python3", args);
    expect(baseline.stdout.trim()).toBe("0");
    const restricted = await execCommand("/usr/bin/python3", args, {
      envOverlay: environment(await target()),
      timeout: 3000,
    });
    expect(Number(restricted.stdout.trim())).not.toBe(0);
  });

  it("blocks reading another process environment while allowing the process to start", async () => {
    const marker = "paseo-test-cross-project-secret";
    const other = spawn("/bin/sleep", ["10"], {
      env: { PATH: "/usr/bin:/bin", PASEO_TEST_SECRET: marker },
    });
    try {
      const args = ["eww", "-p", String(other.pid), "-o", "command="];
      const baseline = await promisify(execFile)("/bin/ps", args);
      expect(baseline.stdout).toContain(marker);
      const port = await target();
      const restricted = await execCommand("/bin/ps", args, {
        envOverlay: environment(port),
        timeout: 3000,
      }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? "" }));
      expect(restricted.stdout).not.toContain(marker);
    } finally {
      other.kill();
    }
  });

  it("allows the managed loopback service listener without allowing other listeners or direct egress", async () => {
    const proxyPort = await target();
    const servicePort = await target();
    await new Promise<void>((resolve) => servers.at(-1)!.close(() => resolve()));
    const { stdout } = await execCommand(
      "/usr/bin/python3",
      [
        "-c",
        `
import socket,sys,json
results={}
for name,port in [("service",int(sys.argv[1])),("other",0)]:
 s=socket.socket()
 try: s.bind(("127.0.0.1",port));s.listen();results[name]="listening"
 except OSError as e: results[name]=e.errno
 s.close()
print(json.dumps(results))
`,
        String(servicePort),
      ],
      {
        envOverlay: {
          ...environment(proxyPort),
          PASEO_PROJECT_NETWORK_SERVICE_PORT: String(servicePort),
        },
        timeout: 3000,
      },
    );
    expect(JSON.parse(stdout)).toEqual({ service: "listening", other: 1 });
  });

  it("allows only proxy TCP and denies other IPv4, IPv6, UDP and Unix sockets", async () => {
    const proxyPort = await target();
    const deniedPort = await target();
    const ipv6Port = await target("::1");
    const directory = await mkdtemp(path.join(tmpdir(), "paseo-seatbelt-"));
    directories.push(directory);
    const unixPath = path.join(directory, "socket");
    const unix = createServer((socket) => socket.end());
    servers.push(unix);
    await new Promise<void>((resolve) => unix.listen(unixPath, resolve));
    const script = `
import socket,sys,json
proxy,denied,ipv6=int(sys.argv[1]),int(sys.argv[2]),int(sys.argv[3])
results={}
def attempt(name,family,kind,address):
 s=socket.socket(family,kind);s.settimeout(1)
 try:
  s.connect(address)
  if kind==socket.SOCK_DGRAM: s.send(b"test")
  results[name]="connected"
 except OSError as e: results[name]=e.errno
 finally: s.close()
attempt("proxy",socket.AF_INET,socket.SOCK_STREAM,("127.0.0.1",proxy))
attempt("other",socket.AF_INET,socket.SOCK_STREAM,("127.0.0.1",denied))
attempt("public",socket.AF_INET,socket.SOCK_STREAM,("1.1.1.1",443))
attempt("ipv6",socket.AF_INET6,socket.SOCK_STREAM,("::1",ipv6))
attempt("udp",socket.AF_INET,socket.SOCK_DGRAM,("127.0.0.1",proxy))
attempt("dns",socket.AF_INET,socket.SOCK_DGRAM,("1.1.1.1",53))
attempt("unix",socket.AF_UNIX,socket.SOCK_STREAM,sys.argv[4])
print(json.dumps(results))
`;
    const { stdout } = await execCommand(
      "/usr/bin/python3",
      ["-c", script, String(proxyPort), String(deniedPort), String(ipv6Port), unixPath],
      { envOverlay: environment(proxyPort), timeout: 5000 },
    );
    expect(JSON.parse(stdout)).toEqual({
      proxy: "connected",
      other: 1,
      public: 1,
      ipv6: 1,
      udp: 1,
      dns: 1,
      unix: 1,
    });
  });

  it("preserves restrictions after double-fork, reparenting and environment clearing", async () => {
    const proxyPort = await target();
    const deniedPort = await target();
    const script = `
import os,socket,sys
read,write=os.pipe()
if os.fork()==0:
 os.close(read)
 if os.fork()!=0: os._exit(0)
 os.environ.clear();os.setsid()
 try:
  socket.create_connection(("127.0.0.1",int(sys.argv[1])),1)
  result=b"escaped"
 except PermissionError: result=b"blocked"
 os.write(write,result);os._exit(0)
os.close(write);os.wait()
print(os.read(read,32).decode())
`;
    const process = spawnProcess(
      "/bin/sh",
      ["-c", 'exec "$@"', "sh", "/usr/bin/python3", "-c", script, String(deniedPort)],
      {
        envOverlay: environment(proxyPort),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    process.stdout!.on("data", (data) => {
      output += data;
    });
    const exit = await new Promise<number | null>((resolve, reject) => {
      process.once("error", reject);
      process.once("close", resolve);
    });
    expect(exit).toBe(0);
    expect(output.trim()).toBe("blocked");
  });

  it("keeps direct networking denied when the proxy disappears", async () => {
    const proxyPort = await target();
    await new Promise<void>((resolve) => servers[0]!.close(() => resolve()));
    const deniedPort = await target();
    const { stdout } = await execCommand(
      "/usr/bin/python3",
      [
        "-c",
        `
import socket,sys
try: socket.create_connection(("127.0.0.1",int(sys.argv[1])),1)
except PermissionError: print("blocked")
`,
        String(deniedPort),
      ],
      { envOverlay: environment(proxyPort), timeout: 5000 },
    );
    expect(stdout.trim()).toBe("blocked");
  });

  it("rejects shell-option launches rather than parsing a sandbox profile as shell text", async () => {
    await expect(
      execCommand("/bin/echo", ["hello"], {
        envOverlay: environment(43123),
        shell: true,
      }),
    ).rejects.toThrow("Project network isolation requires an explicit shell executable");
  });
});
