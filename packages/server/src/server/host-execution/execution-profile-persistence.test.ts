import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";

import {
  DEFAULT_EXECUTION_PROFILE_CONFIG,
  getExecutionProfilePath,
  loadExecutionProfileConfig,
  saveExecutionProfileConfig,
} from "./execution-profile-persistence.js";
import { PRIVATE_FILE_MODE } from "../private-files.js";

const MODE_MASK = 0o777;

function createTempHome(): string {
  return mkdtempSync(path.join(tmpdir(), "paseo-exec-profile-"));
}

function modeOf(filePath: string): number {
  return statSync(filePath).mode & MODE_MASK;
}

describe("execution profile persistence", () => {
  test("文件不存在时返回默认配置", () => {
    const home = createTempHome();
    try {
      expect(loadExecutionProfileConfig(home)).toEqual({ zeroInjection: false });
      expect(DEFAULT_EXECUTION_PROFILE_CONFIG).toEqual({ zeroInjection: false });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("save 后 load 的 round-trip 一致", () => {
    const home = createTempHome();
    try {
      saveExecutionProfileConfig(home, { zeroInjection: true });
      expect(loadExecutionProfileConfig(home)).toEqual({ zeroInjection: true });

      saveExecutionProfileConfig(home, { zeroInjection: false });
      expect(loadExecutionProfileConfig(home)).toEqual({ zeroInjection: false });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("非法 JSON 时抛错且含文件路径", () => {
    const home = createTempHome();
    const filePath = getExecutionProfilePath(home);
    try {
      writeFileSync(filePath, "{ not valid json\n");
      expect(() => loadExecutionProfileConfig(home)).toThrowError(filePath);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("非法 schema（zeroInjection 非布尔）时抛错", () => {
    const home = createTempHome();
    const filePath = getExecutionProfilePath(home);
    try {
      writeFileSync(filePath, `${JSON.stringify({ zeroInjection: "yes" }, null, 2)}\n`);
      expect(() => loadExecutionProfileConfig(home)).toThrowError(filePath);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("非法 schema（缺少 zeroInjection 字段）时抛错", () => {
    const home = createTempHome();
    const filePath = getExecutionProfilePath(home);
    try {
      writeFileSync(filePath, `${JSON.stringify({}, null, 2)}\n`);
      expect(() => loadExecutionProfileConfig(home)).toThrowError(filePath);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe.skipIf(process.platform === "win32")("execution profile 文件权限", () => {
  test("save 后文件权限为 0600", () => {
    const home = createTempHome();
    try {
      saveExecutionProfileConfig(home, { zeroInjection: true });
      expect(modeOf(getExecutionProfilePath(home))).toBe(PRIVATE_FILE_MODE);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
