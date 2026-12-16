// Official native frame behavior referenced from botmux (MIT); see third-party attribution.
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import { wecomRecord } from "./wecom-async.js";
import {
  normalizeWecomCardEvent,
  normalizeWecomMessage,
  type WecomCardEvent,
  type WecomMessage,
} from "./wecom-messages.js";
import {
  isWecomSubscribeSuccess,
  parseWecomFrame,
  WECOM_ENDPOINT,
  wecomStreamExceedsLimit,
  type ParsedWecomFrame,
} from "./wecom-protocol.js";

export interface WecomTransportOptions {
  botId: string;
  secret: string;
  socketFactory?: (url: string) => WebSocket;
  heartbeatMs?: number;
  reconnectMs?: number;
  maxReconnects?: number;
  ackTimeoutMs?: number;
  authTimeoutMs?: number;
  now?: () => number;
  onMessage?: (message: WecomMessage) => void | Promise<void>;
  onCardEvent?: (event: WecomCardEvent) => void | Promise<void>;
  onState?: (state: "connecting" | "connected" | "reconnecting" | "disconnected") => void;
  onTerminal?: (code: string) => void;
}
interface Delivery {
  frame: unknown;
  resolve(): void;
  reject(error: Error): void;
  timer?: ReturnType<typeof setTimeout>;
}
export class WecomTransport {
  private socket?: WebSocket;
  private stopped = true;
  private authenticated = false;
  private attempts = 0;
  private authTimer?: ReturnType<typeof setTimeout>;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private pings = new Set<string>();
  private queues = new Map<string, Delivery[]>();
  private uncertain = new Set<string>();
  private resolveStart?: () => void;
  private rejectStart?: (error: Error) => void;
  constructor(private readonly options: WecomTransportOptions) {}
  get isConnected(): boolean {
    return this.authenticated && !this.stopped;
  }
  async start(): Promise<void> {
    if (!this.stopped) throw new Error("wecom_already_started");
    this.stopped = false;
    return new Promise((resolve, reject) => {
      this.resolveStart = resolve;
      this.rejectStart = reject;
      this.connect();
    });
  }
  async stop(): Promise<void> {
    this.stopped = true;
    this.clearTimers();
    this.failDeliveries();
    this.rejectStart?.(new Error("wecom_stopped"));
    this.rejectStart = undefined;
    this.resolveStart = undefined;
    const socket = this.socket;
    this.socket = undefined;
    this.authenticated = false;
    socket?.terminate();
    this.options.onState?.("disconnected");
  }
  private clearTimers(): void {
    clearTimeout(this.authTimer);
    clearTimeout(this.reconnectTimer);
    clearInterval(this.heartbeat);
    this.authTimer = undefined;
    this.reconnectTimer = undefined;
    this.heartbeat = undefined;
    this.pings.clear();
  }
  private terminal(code: string): void {
    this.rejectStart?.(new Error(code));
    void this.stop();
    this.options.onTerminal?.(code);
  }
  private connect(): void {
    if (this.stopped) return;
    this.options.onState?.(this.attempts ? "reconnecting" : "connecting");
    let socket: WebSocket;
    try {
      socket = (this.options.socketFactory ?? ((url) => new WebSocket(url, { maxPayload: 65536 })))(
        WECOM_ENDPOINT,
      );
    } catch {
      this.reconnect();
      return;
    }
    this.socket = socket;
    const authId = `aibot_subscribe_${randomUUID()}`;
    this.authTimer = setTimeout(
      () => this.terminal("wecom_authentication_timeout"),
      this.options.authTimeoutMs ?? 10000,
    );
    socket.on("open", () => {
      if (this.stopped || socket !== this.socket) return;
      socket.send(
        JSON.stringify({
          cmd: "aibot_subscribe",
          headers: { req_id: authId },
          body: { bot_id: this.options.botId, secret: this.options.secret },
        }),
      );
    });
    socket.on("message", (raw) => {
      if (
        this.stopped ||
        socket !== this.socket ||
        Buffer.byteLength(raw.toString(), "utf8") > 65536
      )
        return;
      let value: unknown;
      try {
        value = JSON.parse(raw.toString());
      } catch {
        return;
      }
      const object = wecomRecord(value);
      const frame = parseWecomFrame(value);
      if (wecomRecord(object.headers).req_id === authId && !this.authenticated) {
        if (!frame || !isWecomSubscribeSuccess(frame, authId)) {
          this.terminal("wecom_authentication_failed");
          return;
        }
        this.authenticatedConnection(socket);
        return;
      }
      if (!frame || !this.authenticated) return;
      this.handleFrame(frame, socket);
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      if (socket !== this.socket) return;
      this.socket = undefined;
      this.authenticated = false;
      this.clearTimers();
      this.failDeliveries();
      this.reconnect();
    });
  }
  private authenticatedConnection(socket: WebSocket): void {
    clearTimeout(this.authTimer);
    this.authenticated = true;
    this.options.onState?.("connected");
    this.resolveStart?.();
    this.resolveStart = undefined;
    this.rejectStart = undefined;
    this.heartbeat = setInterval(() => {
      if (this.pings.size >= 2) {
        socket.terminate();
        return;
      }
      const id = `ping_${randomUUID()}`;
      this.pings.add(id);
      socket.send(JSON.stringify({ cmd: "ping", headers: { req_id: id } }));
    }, this.options.heartbeatMs ?? 30000);
  }
  private handleFrame(frame: ParsedWecomFrame, socket: WebSocket): void {
    const id = frame.headers.req_id;
    if (frame.cmd === "aibot_event_callback") {
      if (wecomRecord(frame.body.event).eventtype === "disconnected_event") {
        this.terminal("wecom_replaced");
        return;
      }
      const event = normalizeWecomCardEvent(
        frame.body,
        id,
        this.options.botId,
        (this.options.now ?? Date.now)(),
      );
      if (event) this.invoke(() => this.options.onCardEvent?.(event), socket);
      return;
    }
    if (frame.cmd === "aibot_msg_callback") {
      const message = normalizeWecomMessage(frame.body, id, this.options.botId);
      if (message) this.invoke(() => this.options.onMessage?.(message), socket);
      return;
    }
    if (this.pings.has(id)) {
      if (frame.errcode === 0) this.pings.clear();
      return;
    }
    if (!frame.cmd) {
      const queue = this.queues.get(id);
      const delivery = queue?.shift();
      if (!delivery) return;
      clearTimeout(delivery.timer);
      if (frame.errcode === 0) delivery.resolve();
      else delivery.reject(new Error("wecom_delivery_rejected"));
      if (queue?.length) this.dispatch(id);
      else this.queues.delete(id);
    }
  }
  private invoke(handler: () => void | Promise<void>, socket: WebSocket): void {
    void Promise.resolve()
      .then(() => {
        if (!this.stopped && this.socket === socket && this.authenticated) return handler();
        return undefined;
      })
      .catch(() => {});
  }
  private reconnect(): void {
    if (this.stopped) return;
    if (++this.attempts > (this.options.maxReconnects ?? 10)) {
      this.terminal("wecom_reconnect_exhausted");
      return;
    }
    this.options.onState?.("reconnecting");
    this.reconnectTimer = setTimeout(
      () => this.connect(),
      Math.min((this.options.reconnectMs ?? 1000) * 2 ** (this.attempts - 1), 30000),
    );
  }
  private failDeliveries(): void {
    for (const [id, queue] of this.queues)
      for (const item of queue) {
        if (item.timer) this.uncertain.add(id);
        clearTimeout(item.timer);
        item.reject(new Error(item.timer ? "wecom_delivery_uncertain" : "wecom_disconnected"));
      }
    this.queues.clear();
  }
  private send(id: string, cmd: string, body: Record<string, unknown>): Promise<void> {
    if (this.uncertain.has(id)) return Promise.reject(new Error("wecom_delivery_uncertain"));
    if (!this.isConnected || !this.socket) return Promise.reject(new Error("wecom_disconnected"));
    if (!id || this.queues.size >= 100 || this.uncertain.size >= 5000)
      return Promise.reject(new Error("wecom_delivery_limit"));
    return new Promise((resolve, reject) => {
      const queue = this.queues.get(id) ?? [];
      if (queue.length >= 16) {
        reject(new Error("wecom_delivery_limit"));
        return;
      }
      queue.push({ frame: { cmd, headers: { req_id: id }, body }, resolve, reject });
      this.queues.set(id, queue);
      if (queue.length === 1) this.dispatch(id);
    });
  }
  private dispatch(id: string): void {
    const item = this.queues.get(id)?.[0];
    if (!item) return;
    item.timer = setTimeout(() => {
      this.uncertain.add(id);
      const queue = this.queues.get(id);
      this.queues.delete(id);
      for (const pending of queue ?? []) pending.reject(new Error("wecom_delivery_uncertain"));
    }, this.options.ackTimeoutMs ?? 10000);
    try {
      this.socket!.send(JSON.stringify(item.frame), (error) => {
        if (error) this.failDeliveries();
      });
    } catch {
      this.failDeliveries();
    }
  }
  reply(requestId: string, text: string): Promise<void> {
    if (wecomStreamExceedsLimit(text)) return Promise.reject(new Error("wecom_reply_too_large"));
    return this.send(requestId, "aibot_respond_msg", {
      msgtype: "stream",
      stream: { id: randomUUID(), content: text, finish: true },
    });
  }
  card(requestId: string, card: Record<string, unknown>): Promise<void> {
    return this.send(requestId, "aibot_respond_msg", {
      msgtype: "template_card",
      template_card: card,
    });
  }
  /** Official @wecom/aibot-node-sdk sendMessage: chatid + markdown, correlated ACK. */
  sendMessage(requestId: string, chatId: string, text: string): Promise<void> {
    if (!chatId.trim() || !text.trim()) return Promise.reject(new Error("wecom_message_required"));
    if (Buffer.byteLength(text, "utf8") > 20480)
      return Promise.reject(new Error("wecom_message_too_large"));
    return this.send(requestId, "aibot_send_msg", {
      chatid: chatId,
      msgtype: "markdown",
      markdown: { content: text },
    });
  }
  updateCard(event: WecomCardEvent, card: Record<string, unknown>): Promise<void> {
    if (
      (this.options.now ?? Date.now)() - event.receivedAt >= 5000 ||
      event.botId !== this.options.botId ||
      card.task_id !== event.taskId
    ) {
      return Promise.reject(new Error("wecom_card_expired"));
    }
    return this.send(event.requestId, "aibot_respond_update_msg", {
      response_type: "update_template_card",
      template_card: card,
      userids: [event.userId],
    });
  }
}
