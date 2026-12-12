import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import path from "node:path";
import { Command } from "commander";
import { z } from "zod";

const SandboxSchema = z.object({
  home: z.string(),
  port: z.number().int().positive(),
  entrypoint: z.string(),
});
type Sandbox = z.infer<typeof SandboxSchema>;
type Runner = (args: string[], env: NodeJS.ProcessEnv, cwd: string) => Promise<number>;
const runProcess: Runner = async (args, env, cwd) => {
  const child = spawn(process.execPath, args, { env, cwd, stdio: "inherit" });
  const [code] = await once(child, "exit");
  return typeof code === "number" ? code : 1;
};

async function sandboxPort(): Promise<number> {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const closed = once(server, "close");
  server.close();
  await closed;
  if (typeof address !== "object" || !address) throw new Error("无法分配沙箱端口");
  return address.port;
}

export class DevSandbox {
  readonly root: string;
  constructor(
    readonly repo: string,
    private readonly execute: Runner = runProcess,
  ) {
    this.root = path.join(path.resolve(repo), ".dev/agent-dock-sandbox");
  }
  private get file() {
    return path.join(this.root, "sandbox.json");
  }
  private environment(sandbox: Sandbox): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, PASEO_HOME: sandbox.home };
    delete env.PASEO_HOST;
    delete env.PASEO_DEV_SEED_HOME;
    return env;
  }
  async status(): Promise<Sandbox> {
    const sandbox = SandboxSchema.parse(JSON.parse(await readFile(this.file, "utf8")));
    if (
      sandbox.home !== path.join(this.root, "home") ||
      sandbox.entrypoint !== path.join(this.repo, "packages/cli/dist/index.js")
    ) {
      throw new Error("沙箱记录不属于当前仓库。");
    }
    return sandbox;
  }
  async up(): Promise<Sandbox> {
    const entrypoint = path.join(this.repo, "packages/cli/dist/index.js");
    await access(entrypoint).catch(() => {
      throw new Error("先在仓库根目录运行 npm run build:server。");
    });
    let sandbox: Sandbox;
    try {
      sandbox = await this.status();
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      const port = await sandboxPort();
      sandbox = { home: path.join(this.root, "home"), entrypoint, port };
      await mkdir(sandbox.home, { recursive: true });
      await writeFile(
        path.join(sandbox.home, "config.json"),
        JSON.stringify({
          version: 1,
          daemon: { listen: `127.0.0.1:${port}`, relay: { enabled: false } },
          pluginsEnabled: true,
          features: {
            webUi: { enabled: true, distDir: path.join(this.repo, "packages/app/dist") },
          },
        }),
        { mode: 0o600 },
      );
      await writeFile(this.file, JSON.stringify(sandbox), { mode: 0o600 });
    }
    const code = await this.execute(
      [entrypoint, "daemon", "start"],
      this.environment(sandbox),
      this.repo,
    );
    if (code !== 0) throw new Error(`沙箱启动失败，退出码 ${code}。`);
    return sandbox;
  }
  async run(args: string[]): Promise<number> {
    const sandbox = await this.status();
    return this.execute([sandbox.entrypoint, ...args], this.environment(sandbox), this.repo);
  }
  async down(keepData = false): Promise<void> {
    const sandbox = await this.status();
    const code = await this.execute(
      [sandbox.entrypoint, "daemon", "stop"],
      this.environment(sandbox),
      this.repo,
    );
    if (code !== 0) throw new Error(`沙箱停止失败，退出码 ${code}；数据已保留。`);
    if (!keepData) await rm(this.root, { recursive: true, force: true });
  }
}

export function createDevCommand(): Command {
  const dev = new Command("dev")
    .description("管理当前仓库的隔离开发沙箱")
    .option("--repo <path>", "Paseo 仓库路径", process.cwd());
  const sandbox = () => new DevSandbox(path.resolve(String(dev.opts().repo)));
  dev
    .command("up")
    .description("启动隔离 daemon")
    .action(async () => {
      const current = await sandbox().up();
      process.stdout.write(
        `${JSON.stringify({ ...current, url: `http://127.0.0.1:${current.port}` }, null, 2)}\n`,
      );
    });
  dev
    .command("env")
    .description("显示沙箱配置")
    .action(async () => {
      process.stdout.write(`${JSON.stringify(await sandbox().status(), null, 2)}\n`);
    });
  dev
    .command("run")
    .argument("[args...]", "Paseo CLI 参数")
    .allowUnknownOption()
    .description("在沙箱中运行 CLI")
    .action(async (args: string[]) => {
      process.exitCode = await sandbox().run(args);
    });
  dev
    .command("down")
    .option("--keep-data", "保留沙箱数据")
    .description("停止并清理沙箱")
    .action(async (options: { keepData?: boolean }) => {
      await sandbox().down(options.keepData);
    });
  return dev;
}
