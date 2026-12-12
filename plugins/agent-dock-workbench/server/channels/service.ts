import path from "node:path";
import { Worker } from "node:worker_threads";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { DurableStore } from "../store.js";
import {
  diagnosticInputSchema,
  LarkAgentDockSettingsSchema,
  channelBotSchema,
  type ChannelDiagnosticInput,
  type NativeChannelsBridge,
} from "../../shared/channels.js";

const workerSource = `const { parentPort, workerData } = require('node:worker_threads');
try {
  const expression = new RegExp(workerData.pattern, workerData.flags + 'g');
  const spans = []; let match;
  while (spans.length < 50 && (match = expression.exec(workerData.text))) {
    spans.push({ start: match.index, end: match.index + match[0].length, text: match[0] });
    if (!match[0].length) expression.lastIndex += expression.unicode && /[\\uD800-\\uDBFF]/.test(workerData.text[expression.lastIndex] || '') ? 2 : 1;
  }
  parentPort.postMessage({ valid: true, spans });
} catch { parentPort.postMessage({ valid: false, spans: [], error: 'Invalid regular expression' }); }`;

export class ChannelsService {
  private readonly store: DurableStore<ChannelDiagnosticInput>;
  constructor(directory: string) {
    this.store = new DurableStore(
      path.join(directory, "channels-diagnostics.json"),
      diagnosticInputSchema,
      () => ({ pattern: "(?:P[01]|timeout|OOM|panic)", flags: "i", text: "" }),
    );
  }
  preferences() {
    return this.store.read();
  }
  async saveDiagnostic(input: ChannelDiagnosticInput) {
    const value = diagnosticInputSchema.parse(input);
    await this.store.update((draft) => {
      Object.assign(draft, value);
    });
    return value;
  }
  async state(bridge?: NativeChannelsBridge, botId?: string) {
    const preferences = await this.preferences();
    if (!bridge?.lark.status)
      return {
        available: false,
        error: "This daemon does not expose the authenticated native channel bridge.",
        bots: [],
        activeBotId: null,
        preferences,
        diagnostics: [],
      };
    const status = z
      .object({ activeBotId: z.string().nullable(), bots: z.array(channelBotSchema) })
      .parse(await bridge.lark.status());
    const diagnostics = bridge.lark.diagnostics
      ? (await bridge.lark.diagnostics({ botId })).records.slice(-200)
      : [];
    return {
      ...status,
      available: true,
      error: bridge.lark.diagnostics
        ? null
        : "Native feature diagnostics are not exposed by this daemon.",
      preferences,
      diagnostics,
    };
  }
  async configure(bridge: NativeChannelsBridge | undefined, botId: string, settings: unknown) {
    if (!bridge?.lark.configure)
      throw new Error("This daemon does not expose the authenticated native channel bridge.");
    return bridge.lark.configure({ botId, agentDock: LarkAgentDockSettingsSchema.parse(settings) });
  }
  async diagnose(input: ChannelDiagnosticInput): Promise<{
    valid: boolean;
    spans: { start: number; end: number; text: string }[];
    error?: string;
  }> {
    const value = diagnosticInputSchema.parse(input);
    if (new Set(value.flags).size !== value.flags.length)
      return { valid: false, error: "Duplicate regex flags", spans: [] };
    const worker = new Worker(workerSource, {
      eval: true,
      workerData: value,
      resourceLimits: { maxOldGenerationSizeMb: 16 },
    });
    const controller = new AbortController();
    try {
      return await Promise.race([
        once(worker, "message", { signal: controller.signal }).then(([result]) => result),
        once(worker, "exit", { signal: controller.signal }).then(() => ({
          valid: false,
          spans: [],
          error: "Regex worker exited",
        })),
        delay(
          200,
          { valid: false, spans: [], error: "Regex execution timed out" },
          { signal: controller.signal },
        ),
      ]);
    } catch {
      return { valid: false, spans: [], error: "Regex worker failed" };
    } finally {
      controller.abort();
      await worker.terminate();
    }
  }
}
