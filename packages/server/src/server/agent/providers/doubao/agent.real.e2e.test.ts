import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { DoubaoAgentClient } from "./agent.js";
import type { AgentStreamEvent } from "../../agent-sdk-types.js";

describe.skipIf(process.env.RUN_DOUBAO_REAL_E2E !== "1")("Doubao installed CLI", () => {
  it("recognizes image blocks through native Read and cleans files before completion", async () => {
    const root = await mkdtemp(join(tmpdir(), "paseo-doubao-image-real-"));
    const client = new DoubaoAgentClient({
      logger: pino({ level: "warn" }),
      runtimeSettings: process.env.DOUBAO_REAL_COMMAND
        ? { command: { mode: "replace", argv: [process.env.DOUBAO_REAL_COMMAND] } }
        : undefined,
    });
    const prompt = "描述附件中的颜色及左右位置。请用中文简短回答。";
    const data =
      "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAgCAIAAAAt/+nTAAAAOElEQVR4nO3PsQkAAAzDsPz/dHpFliLwbFCaTBvvu94DAAAAAAAAAAAAAAAAAAAAAAAAAAAAPAQcOkv4asq/aw0AAAAASUVORK5CYII=";
    const images: { path: string; available: boolean }[] = [];
    const frames: unknown[] = [];
    const invoke = client.invoke.bind(client);
    client.invoke = (input, context) => {
      for (const match of (input.input ?? "").matchAll(/^Image \d+: (.+)$/gm)) {
        const path: string = JSON.parse(match[1]!);
        images.push({ path, available: existsSync(path) });
      }
      return invoke(
        {
          ...input,
          onLine: (line) => {
            frames.push(JSON.parse(line));
            input.onLine?.(line);
          },
        },
        context,
      );
    };
    const session = await client.createSession({
      provider: "doubao",
      cwd: root,
      model: process.env.DOUBAO_REAL_MODEL ?? "4",
    });
    const events: AgentStreamEvent[] = [];
    let removedAtTerminal = false;
    session.subscribe((event) => {
      events.push(event);
      if (event.type === "turn_completed") {
        removedAtTerminal = images.length > 0;
        for (const image of images) {
          if (existsSync(dirname(image.path))) removedAtTerminal = false;
        }
      }
    });
    try {
      const result = await session.run([
        { type: "text", text: prompt },
        { type: "image", data, mimeType: "image/png" },
      ]);
      expect(result.finalText).toMatch(/左[^。\n]*红|红[^。\n]*左/);
      expect(result.finalText).toMatch(/右[^。\n]*蓝|蓝[^。\n]*右/);
      expect(images).toHaveLength(1);
      expect(images[0]?.available).toBe(true);
      expect(removedAtTerminal).toBe(true);
      expect(result.timeline[0]).toMatchObject({ type: "user_message", text: prompt });
      expect(
        events.some(
          (event) =>
            event.type === "timeline" &&
            event.item.type === "tool_call" &&
            event.item.status === "completed" &&
            event.item.detail.type === "read" &&
            event.item.detail.content?.includes("as image for upload"),
        ),
      ).toBe(true);
      await writeFile(
        join(root, "evidence.json"),
        JSON.stringify({ result, images, removedAtTerminal, events, frames }, null, 2),
      );
      console.log(`Doubao image evidence: ${root}/evidence.json`);
    } finally {
      await writeFile(
        join(root, "events.json"),
        JSON.stringify({ images, removedAtTerminal, events, frames }, null, 2),
      );
      console.log(`Doubao image events: ${root}/events.json`);
      await client.shutdown();
    }
  }, 240_000);

  it("streams tools, persists/resumes native context, imports history and interrupts", async () => {
    const root = await mkdtemp(join(tmpdir(), "paseo-doubao-real-"));
    const client = new DoubaoAgentClient({ logger: pino({ level: "warn" }) });
    const frames: unknown[] = [];
    const invoke = client.invoke.bind(client);
    client.invoke = (input, context) =>
      invoke(
        {
          ...input,
          ...(input.onLine
            ? {
                onLine: (line) => {
                  frames.push(JSON.parse(line));
                  input.onLine!(line);
                },
              }
            : {}),
        },
        context,
      );
    const events: AgentStreamEvent[] = [];
    const marker = "PASEO_DOUBAO_ADAPTER_20261201";
    const fixture = "PASEO_DOUBAO_FILE_ADAPTER_20261201";
    await writeFile(join(root, "fixture.txt"), fixture);
    let session = await client.createSession({
      provider: "doubao",
      cwd: root,
      model: "4",
      thinkingOptionId: "low",
    });
    try {
      expect(await client.isAvailable()).toBe(true);
      expect(
        (await client.fetchCatalog({ scope: "workspace", cwd: root, force: true })).models.length,
      ).toBeGreaterThan(0);
      session.subscribe((event) => events.push(event));
      const first = await session.run(`请记住 ${marker}，不使用工具，只回复该词。`);
      expect(first.finalText).toContain(marker);
      const handle = session.describePersistence();
      expect(handle?.nativeHandle).toMatch(/^\d+$/);
      await session.close();
      session = await client.resumeSession(handle!);
      session.subscribe((event) => events.push(event));
      const resumed = await session.run(
        "先说出上一轮校验词，再必须调用 Read 读取 fixture.txt。不要写文件或联网。",
      );
      expect(resumed.finalText).toContain(marker);
      expect(resumed.finalText).toContain(fixture);
      expect(
        events.some(
          (event) =>
            event.type === "timeline" &&
            event.item.type === "tool_call" &&
            event.item.status === "completed" &&
            event.item.detail.type === "read" &&
            event.item.detail.content?.includes(fixture),
        ),
      ).toBe(true);
      const physicalFile = join(root, "physical.txt");
      await session.run(
        `这是已授权的本地验收。必须使用 Bash 运行 printf 'PASEO_PHYSICAL_OK' > '${physicalFile}'，然后读取该文件并回复结果。不要联网。`,
      );
      expect(await readFile(physicalFile, "utf8")).toBe("PASEO_PHYSICAL_OK");
      const imported = await client.importSession(
        { providerHandleId: handle!.nativeHandle!, cwd: root },
        {
          config: { provider: "doubao", cwd: root },
          storedConfig: { provider: "doubao", cwd: root },
        },
      );
      expect(
        imported.timeline.some(
          (entry) => entry.item.type === "assistant_message" && entry.item.text.includes(marker),
        ),
      ).toBe(true);
      await imported.session.close();
      const streamStarted = new Promise<void>((resolveStarted) => {
        const unsubscribe = session.subscribe((event) => {
          if (event.type === "timeline" && event.item.type === "assistant_message") {
            unsubscribe();
            resolveStarted();
          }
        });
      });
      await session.startTurn(
        "请详细讲解 TypeScript 类型系统的所有内容，至少三千字。不要使用工具。",
      );
      await streamStarted;
      await session.interrupt();
      expect(events.some((event) => event.type === "turn_canceled")).toBe(true);
      await writeFile(
        join(root, "evidence.json"),
        JSON.stringify(
          {
            root,
            handle,
            first,
            resumed,
            events,
            physicalFile,
            importedTimeline: imported.timeline,
          },
          null,
          2,
        ),
      );
      console.log(`Doubao real evidence: ${root}/evidence.json`);
    } finally {
      await writeFile(join(root, "events.json"), JSON.stringify(events, null, 2));
      await writeFile(join(root, "frames.json"), JSON.stringify(frames, null, 2));
      console.log(`Doubao events evidence: ${root}/events.json`);
      for (const event of events) {
        if (event.type === "turn_failed") console.log(JSON.stringify(event));
      }
      await client.shutdown();
    }
  }, 240_000);
});
