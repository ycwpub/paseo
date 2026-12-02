import type { LarkChannelStatus, LarkQueuedMessage } from "@getpaseo/protocol/messages";
import { expect, test } from "../support/fixtures";
import { daemonWsRoutePattern } from "../support/helpers/daemon-port";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

test("renders channel queue pushes above the composer and restores the snapshot on reload", async ({
  page,
}, testInfo) => {
  const agent = await seedMockAgentWorkspace({
    repoPrefix: "lark-relay-queue-",
    title: "Lark relay queue",
  });
  let queuedMessages: LarkQueuedMessage[] = [];
  let status: LarkChannelStatus | null = null;
  const channel = {
    publish: (): void => {
      throw new Error("Channel socket has not connected");
    },
  };
  let browserSendRequests = 0;

  // Use the real isolated daemon for the full app. Supply channel snapshots at
  // the wire boundary; no real Lark credentials or remote messages are needed.
  await page.routeWebSocket(daemonWsRoutePattern(), (ws) => {
    const server = ws.connectToServer();
    channel.publish = () => {
      if (!status) throw new Error("Channel status has not loaded");
      ws.send(
        JSON.stringify({
          type: "session",
          message: {
            type: "channel.lark.status_changed",
            payload: { status: { ...status, queuedMessages } },
          },
        }),
      );
    };
    ws.onMessage((message) => {
      if (typeof message === "string") {
        const parsed = JSON.parse(message) as { message?: { type?: string } };
        if (
          parsed.message?.type === "send_agent_message_request" ||
          parsed.message?.type === "send_agent_message"
        ) {
          browserSendRequests += 1;
        }
      }
      server.send(message);
    });
    server.onMessage((message) => {
      if (typeof message !== "string") {
        ws.send(message);
        return;
      }
      const parsed = JSON.parse(message) as {
        message?: {
          type?: string;
          payload?: { status?: LarkChannelStatus | string; features?: Record<string, boolean> };
        };
      };
      // Preserve the display-only compatibility scenario against an older host.
      if (parsed.message?.type === "status" && parsed.message.payload?.status === "server_info") {
        parsed.message.payload.features = {
          ...parsed.message.payload.features,
          lark_relay_queue_actions: false,
        };
        ws.send(JSON.stringify(parsed));
        return;
      }
      if (
        parsed.message?.type === "channel.lark.get_status.response" &&
        parsed.message.payload?.status &&
        typeof parsed.message.payload.status !== "string"
      ) {
        status = parsed.message.payload.status;
        parsed.message.payload.status = { ...status, queuedMessages };
        ws.send(JSON.stringify(parsed));
        return;
      }
      ws.send(message);
    });
  });

  try {
    await openAgentRoute(page, agent);
    const composer = page.getByRole("textbox").filter({ visible: true }).last();
    await expect(composer).toBeVisible();
    await expect.poll(() => status !== null).toBe(true);
    expect(browserSendRequests).toBe(0);
    queuedMessages = [
      {
        agentId: agent.agentId,
        botId: "bot",
        messageId: "om_b",
        text: "第二条飞书转发消息",
        createdAt: "2026-12-02T08:00:00.000Z",
      },
      {
        agentId: "other-agent",
        botId: "bot",
        messageId: "om_other",
        text: "另一个会话的消息",
        createdAt: "2026-12-02T08:00:01.000Z",
      },
    ];
    channel.publish();
    const queue = page.getByTestId("composer-lark-relay-queue");
    await expect(queue).toBeVisible();
    await expect(queue).toContainText("第二条飞书转发消息");
    await expect(queue).not.toContainText("另一个会话的消息");
    await expect(queue.getByRole("button")).toHaveCount(0);
    const queueBox = await queue.boundingBox();
    const composerBox = await composer.boundingBox();
    expect(queueBox).not.toBeNull();
    expect(composerBox).not.toBeNull();
    expect(queueBox!.y + queueBox!.height).toBeLessThanOrEqual(composerBox!.y);
    await page.screenshot({ path: testInfo.outputPath("lark-queue-visible.png") });

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(queue).toBeVisible();
    await expect(queue).toContainText("第二条飞书转发消息");
    queuedMessages = [];
    channel.publish();
    await expect(queue).toHaveCount(0);
    expect(browserSendRequests).toBe(0);
  } finally {
    await agent.cleanup();
  }
});
