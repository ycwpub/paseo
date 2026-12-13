import { z } from "zod";
import {
  NativeCallResponseSchema,
  NativeCallSignalSchema,
} from "../../../protocol/src/persona-rpc.js";
import type { NativeHostClient } from "./host-runner.js";

/**
 * Consumes the authoritative queued urgent-call signals (`calls.signals`) and
 * answers them with correlated receipts (`calls.respond`). Ringing, answering,
 * hanging up and timing out are real state transitions here; `system.call` URL
 * opening is never used to impersonate a pickup.
 *
 * This is a pure state consumer: the parent runner polls `tick()` on its own
 * cadence and supplies the system communication surface plus the voice engine
 * readiness. Voice-ready is reported only when `onVoiceStart` actually started
 * audio; otherwise the call ends honestly.
 */
export type NativeCallSignal = z.infer<typeof NativeCallSignalSchema>;
export type NativeCallEvent = z.infer<typeof NativeCallResponseSchema>["event"];

export interface CallClock {
  now(): number;
}
export interface CallSystemPort {
  ownership(): "system" | "unsupported";
  reportIncoming(id: string, name: string): Promise<void>;
  join(id: string): Promise<void>;
  end(id: string, reason: string): Promise<void>;
}

interface Ring {
  signal: NativeCallSignal;
  answered: boolean;
}

export class NativeCallConsumer {
  private readonly rings = new Map<string, Ring>();
  private stopped = false;
  constructor(
    readonly input: {
      client: NativeHostClient;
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

  private respond(signal: NativeCallSignal, event: NativeCallEvent): Promise<unknown> {
    return this.input.client.personaMutate("native-host", "calls.respond", {
      signalId: signal.id,
      eventId: globalThis.crypto.randomUUID(),
      event,
    });
  }

  async tick(): Promise<void> {
    if (this.stopped) return;
    const raw = await this.input.client.personaQuery("native-host", "calls.signals");
    const signals = z.array(NativeCallSignalSchema).parse(raw ?? []);
    for (const signal of signals) await this.handle(signal);
    // Ring timeout is settled here, deterministically, against the signal expiry.
    for (const [id, ring] of this.rings) {
      if (!ring.answered && signalExpired(ring.signal, this.input.clock.now())) {
        this.rings.delete(id);
        await this.respond(ring.signal, "ring_timeout");
        await this.input.system.end(id, "unanswered");
      }
    }
  }

  private async handle(signal: NativeCallSignal): Promise<void> {
    switch (signal.kind) {
      case "ring": {
        if (this.rings.has(signal.callId) || signalExpired(signal, this.input.clock.now())) return;
        this.rings.set(signal.callId, { signal, answered: false });
        await this.respond(signal, "ringing");
        await this.input.system.reportIncoming(signal.callId, "Persona");
        return;
      }
      case "ring.stop":
        this.rings.delete(signal.callId);
        await this.respond(signal, "signal.ack");
        await this.input.system.end(signal.callId, "unanswered");
        return;
      case "voice.start": {
        const ring = this.rings.get(signal.callId);
        if (!ring?.answered) return;
        if (await this.input.onVoiceStart(signal)) {
          await this.respond(signal, "voice.ready");
        } else {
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
      default:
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

  get ringing(): readonly { callId: string; title: string; answered: boolean }[] {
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

function signalExpired(signal: NativeCallSignal, now: number): boolean {
  return signal.expiresAt <= now;
}
