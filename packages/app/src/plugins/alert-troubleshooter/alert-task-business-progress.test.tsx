import { describe, expect, it } from "vitest";
import {
  AlertTaskBusinessProgressSchema,
  AlertTaskAuthInspectionSchema,
} from "@getpaseo/protocol/messages";
import { businessProgressModel } from "./alert-task-business-progress-model";
import {
  AlertTaskInspectionController,
  type AlertTaskInspectionClient,
} from "./alert-task-auth-card-model";

const progress = AlertTaskBusinessProgressSchema.parse({
  taskId: "task",
  taskExecutionState: "pending",
  agentExecutionState: "completed",
  phases: [
    "evidence",
    "publish_readback",
    "review",
    "business_writeback",
    "notification",
    "final_verification",
  ].map((phase) => ({
    phase,
    status: phase === "evidence" ? "succeeded" : "pending",
    reason: "recorded_pending",
    evidence: [],
  })),
  blocker: "publish_readback",
  nextAction: "verify_original_receipts",
});
describe("business progress view model", () => {
  it("labels six phases separately from original Agent and task execution", () => {
    const model = businessProgressModel(progress);
    expect(model.phases.map((p) => p.label)).toEqual([
      "排查取证",
      "发布与回读",
      "独立审核",
      "业务写回",
      "通知",
      "最终核验",
    ]);
    expect(model.agent).toBe("已结束（原排查阶段凭据）");
    expect(model.task).toBe("待处理");
    expect(model.blocker).toBe("发布与回读");
    expect(model.action).toContain("原始凭据");
  });
  it("shows unknown legacy and removes unsafe evidence references", () => {
    expect(businessProgressModel().phases.every((p) => p.statusLabel === "未知 / 待核验")).toBe(
      true,
    );
    const changed = structuredClone(progress);
    changed.phases[0]!.evidence = [
      { label: "published_document", url: "file:///etc/passwd" },
      { label: "published_document", url: "https://a.feishu.cn/wiki/node" },
      { label: "published_document", url: "javascript:alert(1)" },
      {
        label: "investigation_result",
        workspaceId: "original",
        relativePath: "reports/original/123.json",
      },
      { label: "investigation_result", workspaceId: "original", relativePath: "/etc/passwd" },
      {
        label: "investigation_result",
        workspaceId: "original",
        relativePath: "reports/../other.json",
      },
      {
        label: "investigation_result",
        workspaceId: "original",
        relativePath: "reports/./123.json",
      },
    ];
    expect(
      businessProgressModel(changed).phases[0]!.evidence.map((e) =>
        "url" in e ? e.url : e.relativePath,
      ),
    ).toEqual(["https://a.feishu.cn/wiki/node", "reports/original/123.json"]);
  });
  it("invalidates a late combined auth/progress response without another query", async () => {
    let calls = 0;
    let reply:
      | ((
          value: Awaited<ReturnType<AlertTaskInspectionClient["inspectAlertTroubleshooterTask"]>>,
        ) => void)
      | undefined;
    const client: AlertTaskInspectionClient = {
      inspectAlertTroubleshooterTask: async () => {
        calls++;
        return new Promise((resolve) => {
          reply = resolve;
        });
      },
    };
    const controller = new AlertTaskInspectionController(
      { pluginId: "bamboo", appId: "app", projectId: "project", taskId: "task" },
      client,
    );
    const pending = controller.inspect(false);
    controller.invalidate();
    // Rejected stale results include progress; no file RPC or per-phase request.
    const binding = {
      source: "unknown",
      appId: null,
      botId: null,
      botSource: "unknown",
      credentialId: null,
      channel: "unknown",
      bytedcliProfile: null,
      larkCliProfile: null,
      credentialRevision: null,
      actorOpenId: null,
      expiresAt: null,
    };
    const check = { status: "not_checked", code: "not_requested" };
    reply!({
      inspection: AlertTaskAuthInspectionSchema.parse({
        taskId: "task",
        original: binding,
        current: binding,
        effectiveCredentialRevision: null,
        hostPersonalOAuth: { status: "unknown", source: "host_personal_oauth" },
        mismatches: [],
        identity: check,
        resource: check,
        scope: check,
        network: check,
        checkedAt: null,
        businessProgress: progress,
      }),
      error: null,
    });
    await pending;
    expect(controller.getSnapshot().inspection).toBeNull();
    expect(calls).toBe(1);
  });
});
