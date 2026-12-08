import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentManager, type AgentManagerEvent } from "../agent/agent-manager.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { createAgentInvocationAccounting } from "./agent-invocation-accounting.js";

describe("foreground cleanup after accounting failure", () => {
  it.each([false, true])(
    "preserves the admission error and permits retry when stream handling fails: %s",
    async (failStreamHandler) => {
      const directory = mkdtempSync(join(tmpdir(), "paseo-usage-cleanup-"));
      const logger = createTestLogger();
      const usage = createAgentInvocationAccounting(directory, logger);
      const events: AgentManagerEvent[] = [];
      let starts = 0;
      const manager = new AgentManager({
        clients: createTestAgentClients({
          onStartTurn: () => {
            starts++;
          },
        }),
        logger,
        invocationAccounting: usage.accounting,
      });
      usage.attach(manager);
      manager.subscribe((event) => events.push(event), { replayState: false });
      const agent = await manager.createAgent(
        { provider: "codex", cwd: directory, modeId: "full-access" },
        undefined,
        {},
      );
      const file = join(directory, "usage", "invocations.json");
      let admissionError: unknown;
      const beforeStart = usage.accounting.beforeStart.bind(usage.accounting);
      vi.spyOn(usage.accounting, "beforeStart").mockImplementation(async (...args) => {
        try {
          await beforeStart(...args);
        } catch (error) {
          admissionError = error;
          throw error;
        }
      });
      const failed = vi.spyOn(usage.accounting, "failed");
      const finalize = vi.spyOn(
        manager as unknown as {
          finalizeForegroundTurn: () => void;
        },
        "finalizeForegroundTurn",
      );
      const streamFailure = failStreamHandler
        ? vi
            .spyOn(
              manager as unknown as {
                appendSystemErrorTimelineMessage: () => Promise<void>;
              },
              "appendSystemErrorTimelineMessage",
            )
            .mockRejectedValueOnce(new Error("stream persistence failed"))
        : undefined;
      try {
        writeFileSync(file, "{unreadable");
        const error = await manager
          .runAgent(agent.id, "first attempt")
          .catch((reason: unknown) => reason);
        expect(error).toBeInstanceOf(Error);
        expect(error).toBe(admissionError);
        expect(failed).toHaveBeenCalledWith(expect.any(String), false, expect.any(Array));
        await expect(failed.mock.results[0]!.value).rejects.toThrow("无法读取调用账本");
        expect(starts).toBe(0);
        expect(finalize).toHaveBeenCalledOnce();
        expect(manager.getAgent(agent.id)).toMatchObject({
          activeForegroundTurnId: null,
          activeTurnId: null,
          lifecycle: "error",
          lastError: (admissionError as Error).message,
        });
        if (streamFailure) expect(streamFailure).toHaveBeenCalledOnce();
        else
          expect(
            events.some(
              (event) => event.type === "agent_stream" && event.event.type === "turn_failed",
            ),
          ).toBe(true);
        rmSync(file);
        const result = await manager.runAgent(agent.id, "respond with exactly: RETRY_OK");
        expect(result.finalText).toBe("RETRY_OK");
        expect(starts).toBe(1);
        expect(manager.getAgent(agent.id)).toMatchObject({
          activeForegroundTurnId: null,
          lifecycle: "idle",
        });
        await usage.stop();
        expect((await usage.ledger.snapshot()).rows[0]?.status).toBe("completed");
      } finally {
        streamFailure?.mockRestore();
        rmSync(file, { force: true });
        await manager.closeAgent(agent.id);
        await usage.stop();
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );
});
