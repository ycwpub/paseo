import { afterEach, describe, expect, it } from "vitest";
import { i18n } from "./i18next";
import { en, zhCN } from "./resources/resolved-resources";
import { chineseTranslationOverrides } from "./resources/chinese-translation-overrides";
import { formatAgentModeLabel, formatThinkingOptionLabel } from "@/agent-controls/labels";

afterEach(async () => {
  await i18n.changeLanguage("en");
});

describe("中文运行时控件文案", () => {
  it.each([
    ["Plan Mode", "计划模式"],
    ["Always Ask", "始终询问"],
    ["Accept File Edits", "自动接受文件编辑"],
    ["Auto mode", "自动模式"],
    ["Bypass Permissions", "跳过权限确认"],
    ["Default Permissions", "默认权限"],
    ["Auto-review", "自动审核"],
    ["Full Access", "完全访问"],
    ["Agent", "智能体"],
    ["Build", "构建"],
    ["Allow All", "全部允许"],
    ["Write Approval", "写入需审批"],
    ["Read Only", "只读"],
    ["Autonomous", "自主模式"],
  ])("仅翻译动态 mode 标签 %s，保留协议 id", async (label, expected) => {
    await i18n.changeLanguage("zh-CN");
    const mode = { id: "vendor/runtime-mode", label };
    expect(formatAgentModeLabel(mode)).toBe(expected);
    expect(mode).toEqual({ id: "vendor/runtime-mode", label });
  });

  it.each([
    ["off", "关闭"],
    ["none", "无"],
    ["minimal", "极低"],
    ["low", "低"],
    ["medium", "中"],
    ["high", "高"],
    ["xhigh", "极高"],
    ["max", "最高"],
    ["auto", "自动"],
    ["default", "默认"],
    ["think-hard", "深度思考"],
  ])("翻译思考级别 %s", async (id, expected) => {
    await i18n.changeLanguage("zh-CN");
    expect(formatThinkingOptionLabel({ id })).toBe(expected);
  });

  it("保留未知产品名、自定义标签和中文标签", async () => {
    await i18n.changeLanguage("zh-CN");
    for (const label of ["Muse Code", "Ultra Code", "MyCustomMode", "研究模式", "/plan"]) {
      expect(formatAgentModeLabel({ id: "plan", label })).toBe(label);
      expect(formatThinkingOptionLabel({ id: "high", label })).toBe(label);
    }
  });

  it("语言切换后重新解析标签，英文不回退到中文", async () => {
    await i18n.changeLanguage("zh-CN");
    expect(formatAgentModeLabel({ id: "plan", label: "Plan" })).toBe("计划");
    await i18n.changeLanguage("en");
    expect(formatAgentModeLabel({ id: "plan", label: "Plan" })).toBe("Plan");
  });

  it("插件日志和模式占位符有完整中文文案", () => {
    expect(zhCN.settings.plugins.logs).toEqual({
      action: "日志",
      title: "日志：{{name}}",
      loading: "正在加载日志...",
      refresh: "刷新",
      refreshing: "正在刷新...",
      errorTitle: "无法加载插件日志",
      empty: "暂无插件输出",
    });
    expect(zhCN.agentControls.mode.searchPlaceholder).toBe("搜索模式...");
    expect(zhCN.agentControls.thinking.select).toBe("选择思考选项");
    expect(zhCN.modelSelector.selectedModel).toBe("选择模型（{{model}}）");
    expect(en.settings.plugins.logs.title).toBe("Logs: {{name}}");
  });

  it("运行时词表的中英键与插值完全对照", () => {
    for (const section of ["runtimeLabels", "runtimeTooltips"] as const) {
      const english = en.agentControls[section];
      const chinese = zhCN.agentControls[section];
      expect(Object.keys(chinese).sort()).toEqual(Object.keys(english).sort());
      for (const [key, text] of Object.entries(chinese)) {
        expect(text, key).toMatch(/[\u4e00-\u9fff]/);
      }
    }
  });

  it("附带思考预算时只翻译级别", async () => {
    await i18n.changeLanguage("zh-CN");
    expect(formatThinkingOptionLabel({ id: "xhigh", label: "XHigh (56 | 8m)" })).toBe(
      "极高 (56 | 8m)",
    );
  });

  it("扩展页面的普通操作文案不保留英文", () => {
    expect(zhCN.settings.general.serviceUrls.label).toBe("脚本服务地址");
    expect(zhCN.settings.general.serviceUrls.description).toContain("打开方式");
    expect(zhCN.settings.browserTools.title).toBe("浏览器工具");
    expect(zhCN.settings.browserTools.warning).toContain("已登录的浏览器状态");
    expect(en.settings.browserTools.enable).toBe("Enable browser tools");
    expect(zhCN.workspace.git.actions.mergePr.squash).toBe("合并 PR（压缩提交）");
    expect(zhCN.workspace.git.actions.autoMerge.enableRebase).toBe("自动合并（变基）");
    expect(zhCN.workspace.git.diff.unified).toBe("统一差异");
    expect(zhCN.workspace.git.diff.split).toBe("并排差异");
    expect(zhCN.workspace.git.diff.base).toBe("基准");
    expect(zhCN.workspace.git.pr.sections.checks).toBe("检查");
    expect(zhCN.workspace.git.pr.accessibility.pullRequest).toBe("拉取请求 #{{number}}");
    expect(zhCN.agentAutocomplete.skillTag).toBe("技能");
    expect(zhCN.workflows.run.workflow).toBe("工作流");
    expect(zhCN.settings.host.badges.relay).toBe("中继");
  });

  it("中文覆盖资源的插值变量与英文事实源匹配，不能静默回退", () => {
    const placeholders = (value: string) =>
      [...value.matchAll(/{{\s*([^{}]+?)\s*}}/g)].map((match) => match[1]).sort();
    function check(candidate: unknown, reference: unknown, path: string) {
      if (typeof candidate === "string") {
        expect(reference, path).toBeTypeOf("string");
        expect(placeholders(candidate), path).toEqual(placeholders(reference as string));
        return;
      }
      if (candidate && typeof candidate === "object") {
        for (const [key, value] of Object.entries(candidate)) {
          check(value, (reference as Record<string, unknown>)?.[key], `${path}.${key}`);
        }
      }
    }
    check(chineseTranslationOverrides, en, "translation");
  });
});
