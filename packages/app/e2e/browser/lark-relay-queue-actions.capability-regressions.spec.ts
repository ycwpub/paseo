import { writeFile } from "node:fs/promises";
import type { WebSocketRoute } from "@playwright/test";
import type { SessionInboundMessage } from "@getpaseo/protocol/messages";
import { expect, test } from "../support/fixtures";
import { daemonWsRoutePattern } from "../support/helpers/daemon-port";
import { createLarkRelayQueueHarness } from "../support/helpers/lark-relay-queue";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

async function sendInjectedSaveFailure(
  socket: Pick<WebSocketRoute, "send">,
  channel: Awaited<ReturnType<typeof createLarkRelayQueueHarness>>,
  requestId: string,
): Promise<void> {
  const status = await channel.status();
  socket.send(
    JSON.stringify({
      type: "session",
      message: {
        type: "channel.lark.queue.mutate.response",
        payload: { requestId, status, error: "Injected save failure" },
      },
    }),
  );
}

test("Lark queue controls edit, cancel, remove, steer and reorder the authoritative service queue", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const agent = await seedMockAgentWorkspace({
    repoPrefix: "lark-queue-actions-",
    title: "Lark queue actions",
    model: "one-minute-stream",
  });
  const channel = await createLarkRelayQueueHarness(agent.agentId);
  let localSends = 0;
  let archiveRequests = 0;
  let failNextSave = false;
  const pendingRequests: Promise<void>[] = [];
  await page.routeWebSocket(daemonWsRoutePattern(), (ws) => {
    const server = ws.connectToServer();
    channel.setEmitter((message) => ws.send(JSON.stringify({ type: "session", message })));
    ws.onMessage((message) => {
      if (typeof message === "string") {
        const parsed = JSON.parse(message) as { message?: SessionInboundMessage };
        const request = parsed.message;
        if (
          request?.type === "channel.lark.get_status.request" ||
          request?.type === "channel.lark.queue.mutate.request" ||
          request?.type === "channel.lark.user_oauth.get_status.request" ||
          request?.type === "channel.lark.user_oauth.verify.request"
        ) {
          if (
            request.type === "channel.lark.queue.mutate.request" &&
            request.action.type === "save" &&
            failNextSave
          ) {
            failNextSave = false;
            pendingRequests.push(sendInjectedSaveFailure(ws, channel, request.requestId));
            return;
          }
          const work = channel.request(request);
          pendingRequests.push(work);
          return;
        }
        if (request?.type.startsWith("send_agent_message")) localSends += 1;
        if (request?.type === "archive_agent_request") archiveRequests += 1;
      }
      server.send(message);
    });
    server.onMessage((message) => ws.send(message));
  });
  try {
    await channel.enqueue("om_a", "Running Lark message A");
    await channel.enqueue("om_b", "Queued Lark message B");
    await channel.enqueue("om_c", "Queued Lark message C");
    await channel.enqueue("om_d", "Queued Lark message D");
    await openAgentRoute(page, agent);
    const composer = page.getByRole("textbox").filter({ visible: true }).last();
    const queue = page.getByTestId("composer-lark-relay-queue");
    const edit = () => queue.getByRole("button", { name: "编辑排队消息", exact: true });
    const remove = () => queue.getByRole("button", { name: "撤销排队消息", exact: true });
    const steer = () => queue.getByRole("button", { name: "引导", exact: true });
    const handles = () => queue.getByRole("button", { name: "拖动调整排队消息顺序", exact: true });
    await expect(queue).toBeVisible();
    await expect(edit()).toHaveCount(3);
    await expect(remove()).toHaveCount(3);
    await expect(steer()).toHaveCount(3);
    await expect(handles()).toHaveCount(3);
    await page.screenshot({ path: testInfo.outputPath("lark-queue-actions.png") });

    await composer.fill("Existing composer draft");
    await edit().nth(0).click();
    await expect(composer).toHaveValue("Queued Lark message B");
    await channel.finish();
    expect(channel.prompts).toHaveLength(1);
    expect((await channel.status()).queuedMessages?.[0]?.messageId).toBe("om_b");
    await composer.fill("Edited Lark message B");
    await agent.client.sendAgentMessage(agent.agentId, "Running input shortcut fixture");
    await agent.client.waitForAgentUpsert(
      agent.agentId,
      (snapshot) => snapshot.status === "running",
      15_000,
    );
    failNextSave = true;
    await composer.press("ControlOrMeta+Enter");
    await expect(queue.getByRole("alert")).toHaveText("Injected save failure");
    await expect(composer).toHaveValue("Edited Lark message B");
    expect(channel.prompts).toHaveLength(1);
    expect((await channel.status()).queuedMessages?.[0]?.text).toBe("Queued Lark message B");
    await page.screenshot({ path: testInfo.outputPath("lark-queue-edit-recovery.png") });
    await composer.press("Enter");
    await expect(composer).toHaveValue("Existing composer draft");
    await expect.poll(() => channel.prompts.length).toBe(2);
    expect(channel.prompts[1]).toMatchObject({ behavior: "start", sourceMessageId: "om_b" });
    expect(channel.prompts[1]!.text).toContain("Edited Lark message B");

    await edit().nth(0).click();
    await expect(composer).toHaveValue("Queued Lark message C");
    await composer.fill("Discarded C edit");
    await page.getByRole("button", { name: "取消编辑排队消息", exact: true }).click();
    await expect(composer).toHaveValue("Existing composer draft");
    await expect(queue).toContainText("Queued Lark message C");
    expect((await channel.status()).queuedMessages?.[0]?.text).toBe("Queued Lark message C");
    const commandEdits: string[] = [];
    for (const command of [
      { query: "/cle", text: "/clear", previousText: "Queued Lark message C", pointer: true },
      { query: "/ex", text: "/exit", previousText: "/clear", pointer: false },
    ]) {
      await edit().nth(0).click();
      await expect(composer).toHaveValue(command.previousText);
      await composer.fill(command.query);
      const suggestion = page
        .getByTestId("composer-autocomplete-popover")
        .getByText(command.text, { exact: true })
        .filter({ visible: true })
        .last();
      await expect(suggestion).toBeVisible();
      if (command.pointer) await suggestion.click();
      else await composer.press("ControlOrMeta+Enter");
      await page.screenshot({
        path: testInfo.outputPath(`lark-queue-${command.text.slice(1)}-selection.png`),
      });
      await expect(composer).toHaveValue(`${command.text} `);
      await expect(
        page.getByTestId("composer-autocomplete-popover").filter({ visible: true }),
      ).toHaveCount(0);
      expect(archiveRequests).toBe(0);
      await expect(page.getByTestId(`workspace-tab-agent_${agent.agentId}`)).toBeVisible();
      await composer.press("Enter");
      await expect(composer).toHaveValue("Existing composer draft");
      await expect
        .poll(async () => (await channel.status()).queuedMessages?.[0]?.text)
        .toBe(command.text);
      const snapshot = await agent.client.fetchAgent({ agentId: agent.agentId });
      expect(snapshot?.agent.id).toBe(agent.agentId);
      expect(snapshot?.agent.archivedAt ?? null).toBeNull();
      commandEdits.push(command.text);
    }
    await page.screenshot({ path: testInfo.outputPath("lark-queue-literal-commands.png") });
    await edit().nth(0).click();
    await expect(composer).toHaveValue("/exit");
    await composer.fill("Queued Lark message C");
    await expect(
      page.getByTestId("composer-autocomplete-popover").filter({ visible: true }),
    ).toHaveCount(0);
    await composer.press("Enter");
    await expect(composer).toHaveValue("Existing composer draft");
    await remove().nth(1).click();
    await expect(queue).not.toContainText("Queued Lark message D");

    await channel.enqueue("om_e", "Queued Lark message E");
    await channel.enqueue("om_f", "Queued Lark message F");
    await expect(handles()).toHaveCount(3);
    const first = await handles().nth(0).boundingBox();
    const last = await handles().nth(2).boundingBox();
    expect(first).not.toBeNull();
    expect(last).not.toBeNull();
    await page.mouse.move(last!.x + last!.width / 2, last!.y + last!.height / 2);
    await page.mouse.down();
    await page.mouse.move(first!.x + first!.width / 2, first!.y + first!.height / 2, { steps: 12 });
    await page.mouse.up();
    await expect
      .poll(async () => (await channel.status()).queuedMessages?.map((item) => item.messageId))
      .toEqual(["om_f", "om_c", "om_e"]);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(steer()).toHaveCount(3);
    await expect(queue).toContainText("Queued Lark message F");
    expect((await queue.innerText()).match(/Queued Lark message [FCE]/g)).toEqual([
      "Queued Lark message F",
      "Queued Lark message C",
      "Queued Lark message E",
    ]);

    await steer().nth(2).click();
    await expect.poll(() => channel.prompts.length).toBe(3);
    expect(channel.prompts[2]).toMatchObject({ behavior: "steer", sourceMessageId: "om_e" });
    expect(channel.prompts[2]!.text).toContain("Queued Lark message E");
    expect(channel.currentSourceMessageId()).toBe("om_e");
    await expect(queue).not.toContainText("Queued Lark message E");
    expect((await channel.status()).queuedMessages?.map((item) => item.messageId)).toEqual([
      "om_f",
      "om_c",
    ]);
    await channel.finish();
    await expect.poll(() => channel.prompts.length).toBe(4);
    expect(channel.prompts[3]?.sourceMessageId).toBe("om_f");
    await channel.finish();
    await expect.poll(() => channel.prompts.length).toBe(5);
    expect(channel.prompts[4]?.sourceMessageId).toBe("om_c");
    await channel.finish();
    await expect(queue).toHaveCount(0);
    expect(localSends).toBe(0);
    expect(archiveRequests).toBe(0);
    expect(channel.prompts.some((prompt) => prompt.sourceMessageId === "om_d")).toBe(false);
    expect(channel.replies).toContain("om_queue_root");
    const evidencePath = testInfo.outputPath("channel-evidence.json");
    await writeFile(
      evidencePath,
      JSON.stringify(
        {
          prompts: channel.prompts,
          replies: channel.replies,
          localSends,
          archiveRequests,
          commandEdits,
        },
        null,
        2,
      ),
    );
    await testInfo.attach("channel-evidence", {
      path: evidencePath,
      contentType: "application/json",
    });
  } catch (error) {
    await page.screenshot({ path: testInfo.outputPath("lark-queue-failure-state.png") });
    await writeFile(
      testInfo.outputPath("failure-state.txt"),
      await page.locator("body").ariaSnapshot(),
    );
    throw error;
  } finally {
    await Promise.all(pendingRequests);
    channel.setEmitter(() => {});
    await channel.close();
    await agent.cleanup();
  }
});
