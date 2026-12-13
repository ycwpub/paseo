import type { DaemonClient } from "@getpaseo/client";
import { expect, test } from "../support/fixtures";
import { attachImageFromMenu } from "../support/helpers/composer";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import {
  openAgentRoute,
  seedMockAgentWorkspace,
  seedRunningMockAgentWorkspace,
} from "../support/helpers/mock-agent";

test.describe("Running conversation follow-up queue", () => {
  test.beforeEach(async () => {
    // Startup imports the developer's MCP definitions into this isolated daemon;
    // the mock provider cannot use them. Disable only these test-local copies.
    const client = await connectDaemonClient<DaemonClient>({ clientIdPrefix: "queue-resources" });
    try {
      const { servers, error } = await client.listMcpServers();
      expect(error).toBeNull();
      for (const server of servers) {
        const updated = await client.updateMcpServer({ id: server.id, enabled: false });
        expect(updated.error).toBeNull();
      }
    } finally {
      await client.close();
    }
  });

  test("Enter queues consecutive messages visibly and supports editing, cancelling and sending now", async ({
    page,
  }) => {
    const agent = await seedRunningMockAgentWorkspace({
      repoPrefix: "queue-follow-up-",
      title: "Follow-up queue",
      initialPrompt: "Hold a running shell tool call for 300000ms.",
    });
    try {
      await openAgentRoute(page, agent);
      const input = page.getByTestId("message-input-root").locator("textarea");
      const rows = page.getByRole("list", { name: "排队消息", exact: true }).getByRole("listitem");
      await expect(input).toBeEditable({ timeout: 30_000 });
      expect((await agent.client.fetchAgent({ agentId: agent.agentId }))?.agent.status).toBe(
        "running",
      );

      for (const text of ["First follow-up.", "Second follow-up."]) {
        await input.fill(text);
        await input.press("Enter");
        await expect(rows.filter({ hasText: text })).toBeVisible();
        await expect(input).toHaveValue("");
        await expect(page.getByTestId("user-message").filter({ hasText: text })).toHaveCount(0);
      }
      await expect(rows).toContainText(["First follow-up.", "Second follow-up."]);
      expect((await agent.client.fetchAgent({ agentId: agent.agentId }))?.agent.status).toBe(
        "running",
      );

      await page.reload();
      await expect(rows).toContainText(["First follow-up.", "Second follow-up."]);
      await rows
        .filter({ hasText: "First follow-up." })
        .getByRole("button", { name: "编辑排队消息", exact: true })
        .click();
      await expect(input).toHaveValue("First follow-up.");
      await input.fill("Revised first follow-up.");
      await input.press("Enter");
      await expect(rows.filter({ hasText: "Revised first follow-up." })).toBeVisible();
      await rows
        .filter({ hasText: "Second follow-up." })
        .getByRole("button", { name: "取消排队消息", exact: true })
        .click();
      await expect(rows).toHaveCount(1);
      await rows.getByRole("button", { name: "立即发送排队消息", exact: true }).click();
      await expect(
        page.getByTestId("user-message").filter({ hasText: "Revised first follow-up." }),
      ).toHaveCount(1);
      await expect(rows).toHaveCount(0);
    } finally {
      await test.info().attach("conversation-before-cleanup", {
        body: await page.locator("body").ariaSnapshot(),
        contentType: "text/plain",
      });
      await agent.cleanup();
    }
  });

  test("queued follow-ups with an image are delivered in order once the running turn finishes", async ({
    page,
  }) => {
    const agent = await seedMockAgentWorkspace({
      repoPrefix: "queue-follow-up-finish-",
      title: "Queue completion",
    });
    try {
      await openAgentRoute(page, agent);
      const input = page.getByTestId("message-input-root").locator("textarea");
      const rows = page.getByRole("list", { name: "排队消息", exact: true }).getByRole("listitem");
      await expect(input).toBeEditable({ timeout: 30_000 });
      await agent.client.sendAgentMessage(
        agent.agentId,
        "Hold a running shell tool call for 20000ms.",
      );
      await expect(
        page
          .getByTestId("user-message")
          .filter({ hasText: "Hold a running shell tool call for 20000ms." }),
      ).toHaveCount(1);
      expect((await agent.client.fetchAgent({ agentId: agent.agentId }))?.agent.status).toBe(
        "running",
      );
      await attachImageFromMenu(page, {
        name: "follow-up.png",
        mimeType: "image/png",
        buffer: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
          "base64",
        ),
      });
      await expect(page.getByTestId("composer-image-attachment-pill")).toBeVisible();
      for (const text of ["Describe the queued image.", "Then summarize the result."]) {
        await input.fill(text);
        await input.press("Enter");
        await expect(rows.filter({ hasText: text })).toBeVisible();
      }
      await expect(rows.first()).toContainText("1 个附件");
      const messages = page.getByTestId("user-message");
      await expect(messages.filter({ hasText: "Then summarize the result." })).toHaveCount(1, {
        timeout: 40_000,
      });
      await agent.client.waitForFinish(agent.agentId, 30_000);
      await expect(messages.filter({ hasText: "Describe the queued image." })).toHaveCount(1);
      const transcript = (await messages.allTextContents()).join("\n");
      expect(transcript.indexOf("Describe the queued image.")).toBeLessThan(
        transcript.indexOf("Then summarize the result."),
      );
      await expect(
        messages
          .filter({ hasText: "Describe the queued image." })
          .getByRole("button", { name: "打开图片附件", exact: true }),
      ).toHaveCount(1);
      await expect(rows).toHaveCount(0);
      await page.reload();
      await expect(messages.filter({ hasText: "Describe the queued image." })).toHaveCount(1);
      await expect(messages.filter({ hasText: "Then summarize the result." })).toHaveCount(1);
      await expect(rows).toHaveCount(0);
    } finally {
      await agent.cleanup();
    }
  });
});
