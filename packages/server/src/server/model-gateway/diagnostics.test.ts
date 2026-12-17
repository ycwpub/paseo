import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ModelGatewayInstallation } from "@getpaseo/protocol/model-gateway";
import {
  GATEWAY_INSTALL_LOG_MAX_BYTES,
  appendGatewayInstallLog,
  checkPipIndexReachability,
  readGatewayFileTail,
} from "./diagnostics.js";

const plan: ModelGatewayInstallation = {
  paths: { python: "/python", venv: "/venv", litellm: "/packages" },
  canInstall: true,
  items: [
    { component: "python", operation: "reuse", path: "/python" },
    { component: "venv", operation: "reuse", path: "/venv" },
    { component: "litellm", operation: "install", path: "/packages" },
  ],
};
const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
it("rotates install.log when it exceeds the configured size", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "gateway-diagnostics-"));
  roots.push(root);
  await writeFile(path.join(root, "install.log"), "x".repeat(GATEWAY_INSTALL_LOG_MAX_BYTES));
  await appendGatewayInstallLog(root, "安装失败 token=secret-value");
  const current = await readFile(path.join(root, "install.log"), "utf8");
  expect(current).toContain("安装失败 token=[REDACTED]");
  expect((await stat(path.join(root, "install.log.1"))).size).toBe(GATEWAY_INSTALL_LOG_MAX_BYTES);
  expect(await readGatewayFileTail(path.join(root, "install.log"), 1024)).toBe(current);
});
it("checks pip source reachability without exposing credentials", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response("", { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  const check = await checkPipIndexReachability(plan, {
    PASEO_MODEL_GATEWAY_PIP_INDEX_URLS: "https://user:pass@mirror.example/simple",
  });
  expect(check).toMatchObject({ id: "pip-index", status: "pass" });
  expect(check.message).toContain("https://mirror.example/simple");
  expect(check.message).not.toContain("user:pass");
  expect(fetch).toHaveBeenCalledOnce();
});
it("fails pip source reachability when every configured source is unreachable", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(new Error("getaddrinfo ENOTFOUND mirror.example")),
  );
  const check = await checkPipIndexReachability(plan, {
    PASEO_MODEL_GATEWAY_PIP_INDEX_URLS: "https://mirror.example/simple",
  });
  expect(check).toMatchObject({ id: "pip-index", status: "fail" });
  expect(check.message).toContain("mirror.example");
});
it("skips pip source checks when the plan reuses every dependency", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const check = await checkPipIndexReachability(
    {
      ...plan,
      items: [
        { component: "python", operation: "reuse", path: "/python" },
        { component: "venv", operation: "reuse", path: "/venv" },
        { component: "litellm", operation: "reuse", path: "/packages" },
      ],
    },
    {},
  );
  expect(check).toMatchObject({ id: "pip-index", status: "pass" });
  expect(fetch).not.toHaveBeenCalled();
});
