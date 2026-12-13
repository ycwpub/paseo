// The urgent-call signal consumer for the Harmony standalone client. It mirrors
// the Apple target's NativeCallCenter and the parent's NativeCallConsumer: ring,
// answer, hang up and time out over the authoritative queued signals, and report
// voice-ready only once a native audio engine actually started. It never opens a
// URL to impersonate a call.
export interface NativeCallSignal {
  id: string;
  callId: string;
  conversationId: string;
  attempt: number;
  kind:
    | "ring"
    | "ring.stop"
    | "voice.start"
    | "voice.stop"
    | "notification"
    | "notification.withdraw";
  title: string;
  mode: "call";
  expiresAt: number;
}
export type NativeCallEvent =
  | "ringing"
  | "answered"
  | "declined"
  | "ring_timeout"
  | "voice.ready"
  | "ended"
  | "notification.delivered"
  | "signal.ack";
export interface CallTransport {
  pollSignals(): Promise<NativeCallSignal[]>;
  respond(signalId: string, eventId: string, event: NativeCallEvent): Promise<void>;
}
export interface CallSystemPort {
  ownership(): "system" | "unsupported";
  reportIncoming(id: string, name: string): Promise<void>;
  join(id: string): Promise<void>;
  end(id: string, reason: string): Promise<void>;
}
export interface CallClock {
  now(): number;
}
interface Ring {
  signal: NativeCallSignal;
  answered: boolean;
}

export class NativeFailure extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class NativeCallCenter {
  private readonly rings = new Map<string, Ring>();
  private stopped = false;
  constructor(
    readonly input: {
      transport: CallTransport;
      system: CallSystemPort;
      clock: CallClock;
      onAnswered?: (signal: NativeCallSignal) => void;
      onVoiceStart: (signal: NativeCallSignal) => Promise<boolean>;
      onVoiceStop: () => Promise<void>;
    },
  ) {}

  stop(): void {
    this.stopped = true;
    this.rings.clear();
  }

  private eventId(): string {
    return globalThis.crypto.randomUUID();
  }

  private respond(signal: NativeCallSignal, event: NativeCallEvent): Promise<void> {
    return this.input.transport.respond(signal.id, this.eventId(), event);
  }

  async tick(): Promise<void> {
    if (this.stopped) return;
    const signals = await this.input.transport.pollSignals();
    for (const signal of signals) await this.handle(signal);
    for (const [id, ring] of this.rings) {
      if (!ring.answered && ring.signal.expiresAt <= this.input.clock.now()) {
        this.rings.delete(id);
        await this.respond(ring.signal, "ring_timeout");
        await this.input.system.end(id, "unanswered");
      }
    }
  }

  private async handle(signal: NativeCallSignal): Promise<void> {
    switch (signal.kind) {
      case "ring":
        if (this.rings.has(signal.callId) || signal.expiresAt <= this.input.clock.now()) return;
        this.rings.set(signal.callId, { signal, answered: false });
        await this.respond(signal, "ringing");
        await this.input.system.reportIncoming(signal.callId, "Persona");
        return;
      case "ring.stop":
        this.rings.delete(signal.callId);
        await this.respond(signal, "signal.ack");
        await this.input.system.end(signal.callId, "unanswered");
        return;
      case "voice.start": {
        const ring = this.rings.get(signal.callId);
        if (!ring?.answered) return;
        if (await this.input.onVoiceStart(signal)) await this.respond(signal, "voice.ready");
        else {
          await this.respond(signal, "ended");
          this.rings.delete(signal.callId);
        }
        return;
      }
      case "voice.stop":
        this.rings.delete(signal.callId);
        await this.respond(signal, "signal.ack");
        await this.input.onVoiceStop();
        return;
      case "notification":
        await this.respond(signal, "notification.delivered");
        return;
      case "notification.withdraw":
        await this.respond(signal, "signal.ack");
        return;
    }
  }

  async answer(callId: string): Promise<void> {
    const ring = this.rings.get(callId);
    if (!ring || ring.answered) return;
    ring.answered = true;
    await this.respond(ring.signal, "answered");
    await this.input.system.join(callId);
    this.input.onAnswered?.(ring.signal);
  }
  async decline(callId: string): Promise<void> {
    const ring = this.rings.get(callId);
    if (!ring || ring.answered) return;
    this.rings.delete(callId);
    await this.respond(ring.signal, "declined");
    await this.input.system.end(callId, "declined");
  }
  async hangUp(callId: string): Promise<void> {
    const ring = this.rings.get(callId);
    if (!ring) return;
    this.rings.delete(callId);
    await this.respond(ring.signal, "ended");
    await this.input.system.end(callId, "remoteEnded");
    await this.input.onVoiceStop();
  }

  get ringing(): { callId: string; title: string; answered: boolean }[] {
    return [...this.rings.values()].map((ring) => ({
      callId: ring.signal.callId,
      title: ring.signal.title,
      answered: ring.answered,
    }));
  }
  get ownership(): "system" | "unsupported" {
    return this.input.system.ownership();
  }
}
