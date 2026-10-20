import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const dialogSource = readFileSync(new URL("./agent-share-dialog.tsx", import.meta.url), "utf8");
const panelSource = readFileSync(new URL("../panels/agent-panel.tsx", import.meta.url), "utf8");

describe("Agent conversation sharing UI", () => {
  it("gates the share entry and exposes all read-only share actions", () => {
    expect(dialogSource).toContain('"agentConversationSharing"');
    expect(dialogSource).toContain("useState(false)");
    expect(dialogSource).toContain("生成分享");
    expect(dialogSource).toContain("生成图片");
    expect(dialogSource).toContain("复制图片到剪切板");
    expect(dialogSource).toContain('shareMode === "link"');
    expect(dialogSource).toContain("copyImageToClipboard");
    expect(dialogSource).toContain("复制链接");
    expect(dialogSource).toContain("查看静态页面");
    expect(dialogSource).toContain("打开长图");
    expect(dialogSource).toContain("包含思考和工具调用");
    expect(dialogSource).toContain("撤销分享");
  });

  it("mounts the share control for a ready Agent conversation", () => {
    expect(panelSource).toContain('from "@/agent-share/agent-share-dialog"');
    expect(panelSource).toContain("<AgentShareControl");
    expect(panelSource).toContain("serverId={serverId}");
    expect(panelSource).toContain("agentId={agentId}");
  });
});
