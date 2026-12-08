import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";

import {
  runLocalExecutionProfileGet,
  runLocalExecutionProfileSet,
} from "./execution-profile-command.js";

function createTempHome(): string {
  return mkdtempSync(path.join(tmpdir(), "paseo-exec-profile-cmd-"));
}

describe("execution profile command（CLI 入口）", () => {
  test("get 默认返回 zeroInjection: false", () => {
    const home = createTempHome();
    try {
      expect(runLocalExecutionProfileGet(home)).toEqual({ config: { zeroInjection: false } });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("set 后 get round-trip 一致", () => {
    const home = createTempHome();
    try {
      expect(runLocalExecutionProfileSet(home, { zeroInjection: true })).toEqual({
        config: { zeroInjection: true },
      });
      expect(runLocalExecutionProfileGet(home)).toEqual({ config: { zeroInjection: true } });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("set 非法 config 抛错向上传播", () => {
    const home = createTempHome();
    try {
      expect(() => runLocalExecutionProfileSet(home, { zeroInjection: "yes" } as never)).toThrow();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
