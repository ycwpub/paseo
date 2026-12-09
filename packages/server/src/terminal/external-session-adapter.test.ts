import { describe, expect, it, vi } from "vitest";
import { execFile as nodeExecFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import {
  createExternalSessionAdapter,
  type EndpointHandle,
  type ExternalExecFile,
} from "./external-session-adapter.js";

/** 构造注入的 execFile mock：按 file/args 分派，返回 stdout 或 Error（触发非零退出）。 */
function execFileMock(
  handler: (file: string, args: readonly string[]) => string | Error,
): ExternalExecFile {
  return (file, args, _options, callback) => {
    const result = handler(file, args);
    if (result instanceof Error) {
      callback(result, "", "");
    } else {
      callback(null, result, "");
    }
  };
}

/** 构造带 errno code 的 OS 错误。 */
function osError(code: string): Error {
  return Object.assign(new Error(`os ${code}`), { code });
}

/** 构造内存端点句柄：read 返回 content 的前 length 字节，write 累积记录。 */
function makeHandle(content: string): {
  handle: EndpointHandle;
  written: () => string;
  closed: () => boolean;
} {
  let written = "";
  let closed = false;
  const handle: EndpointHandle = {
    async read(buffer, _offset, length) {
      const chunk = Buffer.from(content.slice(0, length), "utf8");
      chunk.copy(buffer, 0, 0, chunk.length);
      return { bytesRead: chunk.length };
    },
    async write(buffer, _offset, length) {
      written += buffer.subarray(0, length).toString("utf8");
      return { bytesWritten: length };
    },
    async close() {
      closed = true;
    },
  };
  return { handle, written: () => written, closed: () => closed };
}

describe("external session adapter — listProcesses", () => {
  it.skipIf(process.platform !== "darwin")(
    "preserves the full executable of a real macOS process",
    async () => {
      const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
        stdio: "ignore",
      });
      try {
        const { stdout } = await promisify(nodeExecFile)("ps", [
          "-ww",
          "-p",
          String(child.pid),
          "-o",
          "comm=",
        ]);
        const executable = stdout.trim();
        expect(executable.length).toBeGreaterThan(15);
        const processSnapshot = (await createExternalSessionAdapter().listProcesses()).find(
          (snapshot) => snapshot.pid === child.pid,
        );
        expect(processSnapshot?.executable).toBe(executable);
      } finally {
        child.kill();
      }
    },
  );

  it("macOS：ttysNNN 映射 /dev/ttysNNN，?? 映射 null", async () => {
    const execFile = execFileMock(() =>
      [
        "100 Fri Dec  4 22:36:45 2026 0 ttys000 login",
        "101 Fri Dec  4 22:36:45 2026 501 ttys001 -bash",
        "102 Fri Dec  4 22:36:45 2026 501 ?? zsh",
      ].join("\n"),
    );
    const adapter = createExternalSessionAdapter({ execFile, platform: "darwin" });
    const processes = await adapter.listProcesses();

    expect(processes).toHaveLength(3);
    expect(processes[0]).toMatchObject({
      pid: 100,
      executable: "login",
      uid: 0,
      sourceEndpoint: "/dev/ttys000",
      nativeSession: null,
    });
    expect(processes[0].startTime).toBeGreaterThan(0);
    expect(processes[1].executable).toBe("-bash");
    expect(processes[1].uid).toBe(501);
    expect(processes[1].sourceEndpoint).toBe("/dev/ttys001");
    expect(processes[2].sourceEndpoint).toBeNull();
    expect(processes[2].nativeSession).toBeNull();
  });

  it("Linux：pts/N 映射 /dev/pts/N", async () => {
    const execFile = execFileMock(() => "200 Fri Dec  4 22:36:45 2026 1000 pts/0 bash\n");
    const adapter = createExternalSessionAdapter({ execFile, platform: "linux" });
    const processes = await adapter.listProcesses();

    expect(processes).toHaveLength(1);
    expect(processes[0]).toMatchObject({ pid: 200, uid: 1000, sourceEndpoint: "/dev/pts/0" });
  });

  it("lstart 不可解析时回退 etimes 反推 startTime", async () => {
    const nowMs = 1_700_000_000_000;
    const execFile = execFileMock((_file, args) => {
      if (args[1]?.includes("lstart")) {
        // 非英文 locale 的 lstart 无法被 Date.parse 解析，触发 etimes 回退。
        return "100 五 12月/ 4 22:36:45 2026 501 ttys000 bash\n";
      }
      return "100 3600 501 ttys000 bash\n";
    });
    const adapter = createExternalSessionAdapter({ execFile, platform: "linux", now: () => nowMs });
    const processes = await adapter.listProcesses();

    expect(processes).toHaveLength(1);
    expect(processes[0].pid).toBe(100);
    expect(processes[0].startTime).toBe(nowMs - 3600 * 1000);
  });

  it("过滤 pid<=0、非数字 pid、日期无法解析的非法行", async () => {
    const execFile = execFileMock(() =>
      [
        "0 Fri Dec  4 22:36:45 2026 501 ttys000 bad",
        "abc Fri Dec  4 22:36:45 2026 501 ttys000 bad",
        "300 not-a-date 501 ttys000 bash",
        "301 Fri Dec  4 22:36:45 2026 501 ttys001 good",
      ].join("\n"),
    );
    const adapter = createExternalSessionAdapter({ execFile, platform: "darwin" });
    const processes = await adapter.listProcesses();

    expect(processes).toHaveLength(1);
    expect(processes[0].pid).toBe(301);
    expect(processes[0].executable).toBe("good");
  });
});

describe("external session adapter — resolveTtyOwner", () => {
  it("macOS：lsof 返回 pid 命中，复用 listProcesses 结果", async () => {
    const execFile = execFileMock((file) => {
      if (file === "ps") {
        return [
          "100 Fri Dec  4 22:36:45 2026 0 ttys000 login",
          "101 Fri Dec  4 22:36:45 2026 501 ttys001 -bash",
        ].join("\n");
      }
      if (file === "lsof") {
        return "100\n";
      }
      return "";
    });
    const adapter = createExternalSessionAdapter({ execFile, platform: "darwin" });
    const owners = await adapter.resolveTtyOwner("/dev/ttys000");

    expect(owners).toHaveLength(1);
    expect(owners[0]).toMatchObject({ pid: 100, sourceEndpoint: "/dev/ttys000" });
  });

  it("Linux：fuser 输出解析为持有 pid", async () => {
    const execFile = execFileMock((file) => {
      if (file === "ps") {
        return [
          "100 Fri Dec  4 22:36:45 2026 1000 pts/0 bash",
          "200 Fri Dec  4 22:36:45 2026 1000 pts/1 vim",
        ].join("\n");
      }
      if (file === "fuser") {
        return "/dev/pts/0: 100\n";
      }
      return "";
    });
    const adapter = createExternalSessionAdapter({ execFile, platform: "linux" });
    const owners = await adapter.resolveTtyOwner("/dev/pts/0");

    expect(owners.map((owner) => owner.pid)).toEqual([100]);
  });

  it("无持有者（lsof 空输出）返回 []", async () => {
    const execFile = execFileMock((file) => {
      if (file === "ps") {
        return "100 Fri Dec  4 22:36:45 2026 0 ttys000 login\n";
      }
      return "";
    });
    const adapter = createExternalSessionAdapter({ execFile, platform: "darwin" });
    const owners = await adapter.resolveTtyOwner("/dev/ttys000");

    expect(owners).toEqual([]);
  });

  it("非 /dev/ 前缀直接返回 []，不触发任何 OS 命令", async () => {
    const execFile = vi.fn<ExternalExecFile>();
    const adapter = createExternalSessionAdapter({ execFile, platform: "darwin" });
    const owners = await adapter.resolveTtyOwner("ttys000");

    expect(owners).toEqual([]);
    expect(execFile).not.toHaveBeenCalled();
  });
});

describe("external session adapter — readEndpointOutput", () => {
  it("有界读：截断到 maxBytes", async () => {
    const { handle } = makeHandle("hello world");
    const openEndpoint = vi.fn().mockResolvedValue(handle);
    const adapter = createExternalSessionAdapter({ openEndpoint });
    const output = await adapter.readEndpointOutput("/dev/ttys000", 5);

    expect(output).toBe("hello");
  });

  it("EAGAIN（无数据）返回空串", async () => {
    const handle: EndpointHandle = {
      async read() {
        throw osError("EAGAIN");
      },
      async write() {
        return { bytesWritten: 0 };
      },
      async close() {},
    };
    const openEndpoint = vi.fn().mockResolvedValue(handle);
    const adapter = createExternalSessionAdapter({ openEndpoint });

    await expect(adapter.readEndpointOutput("/dev/ttys000", 10)).resolves.toBe("");
  });

  it("打开失败（无权限）抛中文错误", async () => {
    const openEndpoint = vi.fn().mockRejectedValue(osError("EACCES"));
    const adapter = createExternalSessionAdapter({ openEndpoint });

    await expect(adapter.readEndpointOutput("/dev/ttys000", 10)).rejects.toThrow(/无权限/);
  });
});

describe("external session adapter — sendInput", () => {
  it("正常写入 input", async () => {
    const { handle, written } = makeHandle("");
    const openEndpoint = vi.fn().mockResolvedValue(handle);
    const adapter = createExternalSessionAdapter({ openEndpoint });

    await adapter.sendInput("/dev/ttys000", "ls -la\n");

    expect(written()).toBe("ls -la\n");
    expect(openEndpoint).toHaveBeenCalledWith("/dev/ttys000", expect.any(Number));
  });

  it("空 input 直接返回，不打开端点", async () => {
    const openEndpoint = vi.fn();
    const adapter = createExternalSessionAdapter({ openEndpoint });

    await adapter.sendInput("/dev/ttys000", "");

    expect(openEndpoint).not.toHaveBeenCalled();
  });

  it("无权限（打开失败 EACCES）抛中文错误", async () => {
    const openEndpoint = vi.fn().mockRejectedValue(osError("EACCES"));
    const adapter = createExternalSessionAdapter({ openEndpoint });

    await expect(adapter.sendInput("/dev/ttys000", "x")).rejects.toThrow(/无权限/);
  });

  it("写入失败（ENXIO 端点断开）抛中文错误", async () => {
    const handle: EndpointHandle = {
      async read() {
        return { bytesRead: 0 };
      },
      async write() {
        throw osError("ENXIO");
      },
      async close() {},
    };
    const openEndpoint = vi.fn().mockResolvedValue(handle);
    const adapter = createExternalSessionAdapter({ openEndpoint });

    await expect(adapter.sendInput("/dev/ttys000", "x")).rejects.toThrow(/断开/);
  });
});
