import { Worker } from "node:worker_threads";
import { capabilityKey, LarkCapabilityLedger } from "./ledger.js";

export interface RegexSpan {
  start: number;
  end: number;
  text: string;
}
export type RegexDiagnostic =
  | { valid: true; flags: string; spans: RegexSpan[] }
  | { valid: false; error: string; spans: [] };
const workerSource = `const { parentPort, workerData } = require('node:worker_threads');
try {
  const re = new RegExp(workerData.pattern, workerData.flags + 'g');
  const spans = [];
  let match;
  while (spans.length < 50 && (match = re.exec(workerData.text))) {
    spans.push({ start: match.index, end: match.index + match[0].length, text: match[0] });
    if (!match[0].length) re.lastIndex += re.unicode && /[\\uD800-\\uDBFF]/.test(workerData.text[re.lastIndex] || '') ? 2 : 1;
  }
  parentPort.postMessage({ spans });
} catch { parentPort.postMessage({ error: 'Invalid regular expression' }); }`;

/** Execution stays off the event loop; adversarial patterns are terminated. */
export async function diagnoseRegex(
  pattern: string,
  flags: string,
  text: string,
  timeoutMs = 200,
): Promise<RegexDiagnostic> {
  if (!pattern || pattern.length > 1024)
    return { valid: false, error: "Pattern length must be 1..1024", spans: [] };
  if (!/^[imsu]*$/.test(flags) || new Set(flags).size !== flags.length)
    return { valid: false, error: "Only i/m/s/u flags are supported", spans: [] };
  if (text.length > 8000)
    return { valid: false, error: "Diagnostic text exceeds 8000 characters", spans: [] };
  const normalized = ["i", "m", "s", "u"].filter((flag) => flags.includes(flag)).join("");
  return new Promise((resolve) =>
    startRegexWorker({ pattern, flags: normalized, text, timeoutMs }, resolve),
  );
}
function startRegexWorker(
  input: { pattern: string; flags: string; text: string; timeoutMs: number },
  resolve: (result: RegexDiagnostic) => void,
): void {
  const { pattern, flags: normalized, text, timeoutMs } = input;
  const worker = new Worker(workerSource, {
    eval: true,
    workerData: { pattern, flags: normalized, text },
    resourceLimits: { maxOldGenerationSizeMb: 16 },
  });
  let settled = false;
  const finish = (result: RegexDiagnostic) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    worker.removeAllListeners();
    void worker.terminate();
    resolve(result);
  };
  const timer = setTimeout(
    () => finish({ valid: false, error: "Regex execution timed out", spans: [] }),
    Math.min(1000, Math.max(10, timeoutMs)),
  );
  worker.once("message", (result: { error?: string; spans: RegexSpan[] }) =>
    finish(
      result.error
        ? { valid: false, error: result.error, spans: [] }
        : { valid: true, flags: normalized, spans: result.spans },
    ),
  );
  worker.once("error", () => finish({ valid: false, error: "Regex worker failed", spans: [] }));
  worker.once("exit", () =>
    finish({ valid: false, error: "Regex worker exited before a result", spans: [] }),
  );
}
export const LARK_REGEX_TEMPLATE_VARIABLES = [
  "chatName",
  "chatId",
  "botName",
  "ruleName",
  "pattern",
  "senderName",
  "messageTime",
  "messageText",
  "matchedText",
] as const;
export const LARK_REGEX_PROMPT_TEMPLATES = [
  {
    id: "incident-triage",
    name: "Incident triage",
    pattern: "(?:P[01]|50[0234]|timeout|OOM|panic)",
    promptTemplate:
      "Investigate the alert in {{chatName}}: {{matchedText}}. Summarize impact, likely causes and verifiable mitigations.",
  },
  {
    id: "ticket-breakdown",
    name: "Ticket breakdown",
    pattern: "(?:BUG|ISSUE-\\d+)",
    promptTemplate:
      "Break down the request from {{senderName}} in {{chatName}} into tasks, acceptance criteria and missing context.",
  },
  {
    id: "group-qa",
    name: "Group question",
    pattern: "(?:how to|where is|help)",
    promptTemplate:
      "Answer {{senderName}} in {{chatName}} using verifiable workspace evidence. State uncertainty.",
  },
  {
    id: "monitor-digest",
    name: "Monitor digest",
    pattern: "(?:release|SLA|report)",
    promptTemplate:
      "Summarize the event, metrics and follow-up risks in {{chatName}} at {{messageTime}}.",
  },
  {
    id: "concise-direct",
    name: "Concise direct",
    pattern: "(?:urgent|please handle)",
    promptTemplate: "Respond concisely and accurately to {{senderName}} in {{chatName}}.",
  },
] as const;
export function renderRegexPrompt(template: string, values: Record<string, string>): string {
  if (template.length > 16000) throw new Error("Regex prompt template too large");
  return template.replace(/\{\{([A-Za-z]+)\}\}/g, (token, key: string) =>
    LARK_REGEX_TEMPLATE_VARIABLES.includes(key as (typeof LARK_REGEX_TEMPLATE_VARIABLES)[number]) &&
    Object.hasOwn(values, key)
      ? values[key]!
      : token,
  );
}
export interface RegexRule {
  id: string;
  botId: string;
  appId: string;
  chatId: string;
  enabled: boolean;
  pattern: string;
  flags: string;
  promptTemplate: string;
  replyMode: "thread" | "main";
  threadPolicy: "first_only" | "every_match";
  ignoreBots: boolean;
  ignoredSenderIds: string[];
}
export interface RegexMessage {
  messageId: string;
  chatId: string;
  rootMessageId?: string;
  threadId?: string;
  text: string;
  senderId?: string;
  senderType: "user" | "bot" | "app";
  chatName?: string;
  senderName?: string;
  messageTime?: string;
}
export class LarkRegexTriggers {
  constructor(
    private readonly ledger: LarkCapabilityLedger,
    private readonly dispatch: (input: {
      rule: RegexRule;
      message: RegexMessage;
      prompt: string;
      claimKey: string;
    }) => Promise<{ agentId: string }>,
  ) {}
  async handle(
    rule: RegexRule,
    message: RegexMessage,
    triggerType: "realtime" | "backfill" = "realtime",
  ) {
    if (
      !rule.enabled ||
      rule.chatId !== message.chatId ||
      (rule.ignoreBots && message.senderType !== "user") ||
      (message.senderId && rule.ignoredSenderIds.includes(message.senderId))
    )
      return { triggered: false };
    const diagnostic = await diagnoseRegex(rule.pattern, rule.flags, message.text);
    if (!diagnostic.valid || !diagnostic.spans.length) return { triggered: false, diagnostic };
    const root =
      rule.threadPolicy === "first_only"
        ? (message.rootMessageId ?? message.threadId ?? message.messageId)
        : message.messageId;
    const key = capabilityKey([rule.botId, rule.appId, rule.chatId, rule.id, rule.replyMode, root]);
    if (
      !(await this.ledger.claim("regex-claim", key, {
        ruleId: rule.id,
        messageId: message.messageId,
        root,
      }))
    )
      return { triggered: false, duplicate: true };
    const matchedText = diagnostic.spans.map((span) => span.text).join("\n");
    const prompt = renderRegexPrompt(rule.promptTemplate, {
      chatId: message.chatId,
      chatName: message.chatName ?? "",
      ruleName: rule.id,
      pattern: rule.pattern,
      senderName: message.senderName ?? "",
      messageTime: message.messageTime ?? "",
      messageText: message.text,
      matchedText,
    });
    const hit = {
      ruleId: rule.id,
      botId: rule.botId,
      appId: rule.appId,
      chatId: rule.chatId,
      messageId: message.messageId,
      matchedText,
      spans: diagnostic.spans,
      triggerType,
      prompt,
    };
    try {
      const result = await this.dispatch({ rule, message, prompt, claimKey: key });
      await this.ledger.set("regex-claim", key, "complete", { ...hit, agentId: result.agentId });
      await this.ledger.set("regex-hit", capabilityKey([key, message.messageId]), "complete", {
        ...hit,
        agentId: result.agentId,
        status: "triggered",
      });
      return { triggered: true, agentId: result.agentId, diagnostic };
    } catch {
      // Dispatch may have accepted the turn before failing: never automatically release the claim.
      await this.ledger.set("regex-claim", key, "uncertain", hit);
      await this.ledger.set("regex-hit", capabilityKey([key, message.messageId]), "failed", {
        ...hit,
        status: "failed",
        error: "Regex dispatch outcome uncertain",
      });
      return { triggered: false, uncertain: true, diagnostic };
    }
  }
}
