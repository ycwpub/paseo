import {
  decodeChattersResponse,
  encodePullChattersRequest,
  type LarkChatInfo,
  type LarkIncomingMessage,
} from "./proto.js";

interface CachedName {
  name: string;
  expiresAt: number;
}

export class LarkPrivateChatNames {
  private readonly peers = new Map<string, string>();
  private readonly names = new Map<string, CachedName>();

  constructor(
    private readonly userId: string,
    private readonly history: (
      chat: LarkChatInfo,
      position: number,
      signal: AbortSignal,
    ) => Promise<LarkIncomingMessage[]>,
    private readonly contacts: (payload: Buffer, signal: AbortSignal) => Promise<Buffer>,
  ) {}

  counterpartId(chatId: string) {
    return this.peers.get(chatId);
  }

  async resolve(
    chats: LarkChatInfo[],
    options: { signal?: AbortSignal; onProgress?: (processed: number, total: number) => void } = {},
  ) {
    const privateChats = chats.filter((chat) => chat.type === 1);
    const unnamed = privateChats.filter(
      (chat) => chat.type === 1 && (!chat.name.trim() || /^(private|p2p)$/i.test(chat.name.trim())),
    );
    let processed = 0;
    options.onProgress?.(processed, privateChats.length);
    await this.withBudget(options.signal, 10_000, async (signal) => {
      for (let offset = 0; offset < privateChats.length && !signal.aborted; offset += 4) {
        await Promise.all(
          privateChats.slice(offset, offset + 4).map(async (chat) => {
            await this.identify(chat, signal);
            options.onProgress?.(++processed, privateChats.length);
          }),
        );
      }
    });
    options.signal?.throwIfAborted();
    const userIds = [
      ...new Set(
        privateChats.map((chat) => this.peers.get(chat.id)).filter((id) => id !== undefined),
      ),
    ];
    const missing = userIds.filter((id) => (this.names.get(id)?.expiresAt ?? 0) <= Date.now());
    await this.withBudget(options.signal, 5_000, async (signal) => {
      for (let offset = 0; offset < missing.length && !signal.aborted; offset += 50) {
        try {
          const payload = await this.contacts(
            encodePullChattersRequest(missing.slice(offset, offset + 50)),
            signal,
          );
          for (const user of decodeChattersResponse(payload)) {
            if (user.name.trim())
              this.names.set(user.id, { name: user.name.trim(), expiresAt: Date.now() + 300_000 });
          }
        } catch {
          // A missing display name must not hide a usable chat ID.
        }
      }
    });
    options.signal?.throwIfAborted();
    for (const chat of unnamed) {
      const peer = this.peers.get(chat.id);
      const cached = peer ? this.names.get(peer) : undefined;
      chat.name = cached && cached.expiresAt > Date.now() ? cached.name : "";
    }
    this.trim(this.peers);
    this.trim(this.names);
  }

  private async identify(chat: LarkChatInfo, signal: AbortSignal) {
    if (this.peers.has(chat.id)) return;
    try {
      for (
        let position = chat.lastMessagePosition, page = 0;
        position > 0 && page < 10 && !signal.aborted;
        page++
      ) {
        const messages = await this.history(chat, position, signal);
        const peer = messages.find(
          (message) =>
            message.chatId === chat.id && message.fromId && message.fromId !== this.userId,
        );
        if (peer) {
          this.peers.set(chat.id, peer.fromId);
          return;
        }
        if (!messages.length) return;
        position = Math.max(0, position - 100);
      }
    } catch {
      // Counterpart metadata is optional; directory completeness is independent of it.
    }
  }

  private async withBudget(
    parent: AbortSignal | undefined,
    timeout: number,
    work: (signal: AbortSignal) => Promise<void>,
  ) {
    const controller = new AbortController();
    const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
    const timer = setTimeout(() => controller.abort(), timeout);
    timer.unref();
    try {
      await work(signal);
    } finally {
      clearTimeout(timer);
    }
  }

  private trim<T>(cache: Map<string, T>) {
    for (const id of cache.keys()) {
      if (cache.size <= 10_000) break;
      cache.delete(id);
    }
  }
}
