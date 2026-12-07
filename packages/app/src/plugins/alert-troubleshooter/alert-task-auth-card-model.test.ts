import { describe, expect, it } from "vitest";
import type { AlertTaskAuthBinding, AlertTaskAuthInspection } from "@getpaseo/protocol/messages";
import {
  AlertTaskInspectionController,
  originalAuthorizationTarget,
  taskBindingDetails,
} from "./alert-task-auth-card-model";

const binding: AlertTaskAuthBinding = {
  source: "task_creation",
  appId: "app-original",
  botId: "bot-original",
  botSource: "existing",
  credentialId: null,
  channel: "bot",
  bytedcliProfile: "byted-original",
  larkCliProfile: null,
  credentialRevision: "revision-original",
  actorOpenId: null,
  expiresAt: null,
};
const inspection = { taskId: "task", original: binding } as AlertTaskAuthInspection;
const request = { pluginId: "plugin", appId: "panel", projectId: "project", taskId: "task" };

describe("task auth card model", () => {
  it("authorizes only proven original identity, never current Project", () => {
    expect(originalAuthorizationTarget(binding)).toEqual({
      appId: "app-original",
      botId: "bot-original",
      channel: "bot",
    });
    expect(originalAuthorizationTarget(undefined)).toBeNull();
    expect(originalAuthorizationTarget({ ...binding, channel: "unknown" })).toBeNull();
    expect(taskBindingDetails(binding)).toContainEqual(["lark-cli Profile", "未知"]);
    expect(taskBindingDetails(binding)).toContainEqual(["BYTEDCLI Profile", "byted-original"]);
  });

  it("is demand driven and invalidates responses after task/host/project change or unmount", async () => {
    let calls = 0;
    let resolve!: (value: { inspection: AlertTaskAuthInspection; error: null }) => void;
    const controller = new AlertTaskInspectionController(request, {
      inspectAlertTroubleshooterTask: () => {
        calls += 1;
        return new Promise((done) => {
          resolve = done;
        });
      },
    });
    expect(calls).toBe(0);
    const pending = controller.inspect(true);
    expect(calls).toBe(1);
    controller.invalidate();
    resolve({ inspection, error: null });
    await pending;
    expect(controller.getSnapshot().inspection).toBeNull();
  });

  it("ignores an earlier validation when a newer request finishes first", async () => {
    const completions: ((value: { inspection: AlertTaskAuthInspection; error: null }) => void)[] =
      [];
    const inputs: unknown[] = [];
    const controller = new AlertTaskInspectionController(request, {
      inspectAlertTroubleshooterTask: (input) => {
        inputs.push(input);
        return new Promise((done) => completions.push(done));
      },
    });
    const first = controller.inspect(false);
    const second = controller.inspect(true);
    completions[1]!({ inspection: { ...inspection, taskId: "new" }, error: null });
    await second;
    completions[0]!({ inspection, error: null });
    await first;
    expect(controller.getSnapshot().inspection?.taskId).toBe("new");
    expect(inputs).toEqual([
      { ...request, validateResource: false },
      { ...request, validateResource: true },
    ]);
  });

  it("does not expose raw transport exceptions", async () => {
    const controller = new AlertTaskInspectionController(request, {
      inspectAlertTroubleshooterTask: async () => {
        throw new Error("secret-token");
      },
    });
    await controller.inspect(true);
    expect(JSON.stringify(controller.getSnapshot())).not.toContain("secret-token");
    expect(controller.getSnapshot().error).toBe("任务接入诊断失败，请重新连接后再试");
  });
});
