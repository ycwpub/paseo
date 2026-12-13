import { parseLarkInteractiveCardText } from "../../lark-interactive-card-text.js";
import {
  decodeCardResourcesResponse,
  encodePullCardResourcesRequest,
  type LarkIncomingMessage,
} from "./proto.js";

/** schema 2 native cards carry an old-client placeholder in body and the real
 * body in newBody. Keep the existing parser's body-only allowlist. */
function resourceBody(raw: string): { text: string; streaming: boolean } | undefined {
  if (raw.length > 256 * 1024) return undefined;
  try {
    const card = JSON.parse(raw);
    if (!card || typeof card !== "object" || Array.isArray(card)) return undefined;
    const body = card.newBody ?? card.body;
    if (!body || typeof body !== "object") return undefined;
    const text = parseLarkInteractiveCardText(JSON.stringify({ body }), "body");
    if (text === undefined) return undefined;
    return {
      text,
      streaming: card.config?.streamingMode === true || card.config?.streaming_mode === true,
    };
  } catch {
    return undefined;
  }
}

export class LarkCardBackfill {
  constructor(
    private readonly request: (
      command: number,
      payload: Buffer,
      signal?: AbortSignal,
    ) => Promise<Buffer>,
    private readonly gap: () => never,
  ) {}

  async enrich(messages: LarkIncomingMessage[], signal?: AbortSignal): Promise<void> {
    const cards = messages.filter(
      (message) =>
        message.type === 14 &&
        message.raw.status !== 2 &&
        (typeof message.raw.cardId === "string" || !message.content),
    );
    for (let offset = 0; offset < cards.length; offset += 100) {
      signal?.throwIfAborted();
      const batch = cards.slice(offset, offset + 100);
      const payload = await this.request(1109003, encodePullCardResourcesRequest(batch), signal);
      const results = decodeCardResourcesResponse(payload);
      for (const message of batch) {
        const result = results[message.messageId];
        const content = result?.card?.content?.card;
        if (result?.errCode || !content) this.gap();
        const body = resourceBody(content);
        if (body === undefined) this.gap();
        message.content = body.text;
        message.raw.content = JSON.stringify({ ...JSON.parse(content), text: body.text });
        message.raw.cardStreaming = body.streaming;
      }
    }
  }
}
