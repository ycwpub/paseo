import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildAgentShareMessages,
  renderAgentShareHtml,
  renderAgentShareSvg,
} from "./agent-share-renderer.js";
import { AgentShareStore } from "./agent-share-store.js";

describe("Agent conversation shares", () => {
  it("creates, reads, and revokes an atomic immutable snapshot", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "paseo-agent-share-"));
    const store = new AgentShareStore({
      directory,
      idFactory: () => "shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890",
      now: () => new Date("2026-10-17T00:00:00.000Z"),
    });

    const created = await store.create({
      agentId: "agent-1",
      title: "排查会话",
      messages: [
        {
          role: "user",
          text: "为什么失败？",
          timestamp: "2026-10-16T23:58:00.000Z",
        },
        {
          role: "assistant",
          text: "已经定位。",
          timestamp: "2026-10-16T23:59:00.000Z",
        },
      ],
    });

    expect(await store.get(created.id)).toEqual(created);
    expect(existsSync(path.join(directory, `${created.id}.json`))).toBe(true);
    expect(await store.delete(created.id)).toBe(true);
    expect(await store.get(created.id)).toBeNull();
    expect(await store.delete("../config")).toBe(false);
  });

  it("projects visible conversation content without tool input or hidden control data", () => {
    const messages = buildAgentShareMessages(
      [
        {
          seq: 1,
          timestamp: "2026-10-16T23:50:00.000Z",
          item: {
            type: "user_message",
            text: "请检查 <script>alert(1)</script> token=private-value",
          },
        },
        {
          seq: 2,
          timestamp: "2026-10-16T23:51:00.000Z",
          item: { type: "reasoning", text: "先读取日志" },
        },
        {
          seq: 3,
          timestamp: "2026-10-16T23:52:00.000Z",
          item: {
            type: "tool_call",
            callId: "call-1",
            name: "exec_command",
            status: "completed",
            error: null,
            detail: {
              type: "unknown",
              input: { token: "do-not-share" },
              output: "secret-output",
            },
          },
        },
        {
          seq: 4,
          timestamp: "2026-10-16T23:53:00.000Z",
          item: { type: "assistant_message", text: "问题已修复。" },
        },
      ],
      { includeDetails: true },
    );

    expect(messages.map((message) => [message.role, message.text])).toEqual([
      ["user", "请检查 <script>alert(1)</script> token=[REDACTED]"],
      ["reasoning", "先读取日志"],
      ["tool", "工具：exec_command\n状态：已完成"],
      ["assistant", "问题已修复。"],
    ]);
    expect(JSON.stringify(messages)).not.toContain("do-not-share");
    expect(JSON.stringify(messages)).not.toContain("secret-output");
    expect(JSON.stringify(messages)).not.toContain("private-value");
  });

  it("shares only questions and answers by default", () => {
    const messages = buildAgentShareMessages([
      {
        seq: 1,
        timestamp: "2026-10-16T23:50:00.000Z",
        item: { type: "user_message", text: "问题" },
      },
      {
        seq: 2,
        timestamp: "2026-10-16T23:51:00.000Z",
        item: { type: "reasoning", text: "思考" },
      },
      {
        seq: 3,
        timestamp: "2026-10-16T23:52:00.000Z",
        item: {
          type: "tool_call",
          callId: "call-1",
          name: "exec_command",
          status: "completed",
          error: null,
          detail: null,
        },
      },
      {
        seq: 4,
        timestamp: "2026-10-16T23:53:00.000Z",
        item: { type: "assistant_message", text: "答案" },
      },
    ]);

    expect(messages.map((message) => message.text)).toEqual(["问题", "答案"]);
  });

  it("hides intermediate assistant progress by default and separates it when enabled", () => {
    const rows = [
      {
        seq: 1,
        timestamp: "2026-10-16T23:50:00.000Z",
        item: { type: "user_message" as const, text: "问题" },
      },
      {
        seq: 2,
        timestamp: "2026-10-16T23:51:00.000Z",
        item: { type: "assistant_message" as const, text: "正在分析问题" },
      },
      {
        seq: 3,
        timestamp: "2026-10-16T23:52:00.000Z",
        item: { type: "reasoning" as const, text: "分析过程" },
      },
      {
        seq: 4,
        timestamp: "2026-10-16T23:53:00.000Z",
        item: { type: "assistant_message" as const, text: "最终答案" },
      },
    ];

    expect(buildAgentShareMessages(rows).map((message) => [message.role, message.text])).toEqual([
      ["user", "问题"],
      ["assistant", "最终答案"],
    ]);
    expect(
      buildAgentShareMessages(rows, { includeDetails: true }).map((message) => [
        message.role,
        message.text,
      ]),
    ).toEqual([
      ["user", "问题"],
      ["reasoning", "正在分析问题"],
      ["reasoning", "分析过程"],
      ["assistant", "最终答案"],
    ]);
  });

  it("renders escaped static HTML with no script or mutation surface", () => {
    const snapshot = {
      version: 1 as const,
      id: "shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890",
      agentId: "agent-1",
      title: "<会话>",
      createdAt: "2026-10-17T00:00:00.000Z",
      messages: [
        {
          role: "assistant" as const,
          text: "<script>alert('x')</script>",
          timestamp: "2026-10-16T23:58:00.000Z",
        },
      ],
    };

    const html = renderAgentShareHtml(snapshot);
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("WebSocket");
    expect(html).toContain("仅供阅读");
    expect(html).toContain("最终结果");
  });

  it("renders one tall script-free SVG source with escaped text", () => {
    const svg = renderAgentShareSvg({
      version: 1,
      id: "shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890",
      agentId: "agent-1",
      title: "长图",
      createdAt: "2026-10-17T00:00:00.000Z",
      messages: Array.from({ length: 80 }, (_, index) => ({
        role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
        text: `第 ${index + 1} 条消息 <unsafe>`,
        timestamp: "2026-10-17T00:00:00.000Z",
      })),
    });

    expect(svg).toMatch(/^<svg /);
    expect(svg).toContain("&lt;unsafe&gt;");
    expect(svg).not.toContain("<script");
    const height = Number(svg.match(/height="(\d+)"/u)?.[1]);
    expect(height).toBeGreaterThan(2_000);
  });

  it("never writes a temporary file after a successful create", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "paseo-agent-share-"));
    const store = new AgentShareStore({
      directory,
      idFactory: () => "shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890",
    });
    await store.create({ agentId: "agent-1", title: "会话", messages: [] });
    expect(
      readFileSync(
        path.join(directory, "shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890.json"),
        "utf8",
      ),
    ).toContain('"version": 1');
    expect(
      existsSync(path.join(directory, "shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890.json.tmp")),
    ).toBe(false);
  });
});
