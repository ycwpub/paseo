import pino from "pino";
import type { LarkPromptVariable, LarkChannelTarget } from "@getpaseo/protocol/messages";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { buildLarkPromptVariables, renderLarkPromptTemplate } from "./lark-prompt-variables.js";
import { readLarkGroupMessageProcessorProjectVariables } from "./lark-group-message-processor-prompt.js";
import type { LarkCommandConfig } from "@getpaseo/protocol/channel/lark/command-types";
import type { PreparedLarkSourceAttachments } from "./lark-source-attachments.js";
import { formatLarkAttachmentsHint } from "./lark-message-format.js";

/** Render fresh settings for every active invocation, including reused Agents. */
export async function renderLarkTaskPrompt(input: {
  template: string;
  promptVariables?: LarkPromptVariable[];
  name: string;
  event: NormalizedLarkMessageEvent;
  target: LarkChannelTarget;
  paseoHome: string;
  logger?: pino.Logger;
}) {
  if (!input.template && !input.promptVariables?.length) return "";
  const variables = await buildLarkPromptVariables({
    event: input.event,
    supplementalEvents: [],
    chatName: input.event.topicName,
    name: input.name,
    promptVariables: input.promptVariables,
    projectVariables: await readLarkGroupMessageProcessorProjectVariables({
      processor: { target: input.target },
      paseoHome: input.paseoHome,
      logger: input.logger ?? pino({ level: "silent" }),
    }),
  });
  return renderLarkPromptTemplate(input.template, variables);
}

export async function prepareLarkCommandPrompt(
  config: LarkCommandConfig,
  source: PreparedLarkSourceAttachments,
  event: NormalizedLarkMessageEvent,
  paseoHome: string,
) {
  const customPrompt = await renderLarkTaskPrompt({
    template: config.prompt,
    promptVariables: config.promptVariables,
    name: config.name,
    event: source.event,
    target: config.target,
    paseoHome,
  });
  const dynamic = Boolean(config.promptVariables?.length || config.prompt.includes("{{"));
  const include = config.includeCurrentMessage !== false;
  return {
    text: [
      dynamic ? customPrompt : "",
      ...(include ? [event.text, formatLarkAttachmentsHint(source.attachments)] : []),
    ]
      .filter(Boolean)
      .join("\n\n"),
    systemPrompt: ["只生成指令任务的回答，不要调用消息工具发送回复。", dynamic ? "" : config.prompt]
      .filter(Boolean)
      .join("\n\n"),
    images: include ? source.images : [],
    uploadedImages: include ? source.uploadedImages : [],
  };
}
