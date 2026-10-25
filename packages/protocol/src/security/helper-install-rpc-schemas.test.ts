import { describe, expect, test } from "vitest";
import {
  HelperInstallStartRequestSchema,
  HelperInstallStateSchema,
  HelperInstallSubscribeRequestSchema,
} from "./helper-install-rpc-schemas.js";

describe("helper installation protocol", () => {
  test("does not accept a caller-selected command, destination or password", () => {
    for (const field of ["command", "path", "password"]) {
      expect(
        HelperInstallStartRequestSchema.safeParse({
          type: "security.helper.install.request",
          requestId: "request",
          [field]: "caller controlled",
        }).success,
      ).toBe(false);
    }
  });

  test("requires a valid installation ID for authorization stream access", () => {
    expect(
      HelperInstallSubscribeRequestSchema.safeParse({
        type: "security.helper.subscribe.request",
        requestId: "request",
        taskId: "../some-task",
      }).success,
    ).toBe(false);
  });

  test("represents installed and failed states without storing terminal input", () => {
    expect(
      HelperInstallStateSchema.parse({
        supported: true,
        ready: false,
        path: null,
        reason: "尚未安装",
        task: {
          id: "a128d136-6bb9-4315-ad92-79ce339bc1b0",
          phase: "failed",
          error: "未取得管理员权限",
        },
      }).task?.phase,
    ).toBe("failed");
  });
});
