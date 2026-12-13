import { describe, expect, it } from "vitest";
import {
  NativeHostRunner,
  type NativeHostClient,
  type NativeHostEnrollment,
} from "./host-runner.js";
import type { NativeCallSignal, CallSystemPort } from "./call-consumer.js";
import type { PersonaAdapter, ExecutionJournal } from "./executor.js";
import type { ScreenPacketFrame } from "./screen-transport.js";
import type { PersonaJson } from "../../../protocol/src/persona-rpc.js";

const enrollment = (): NativeHostEnrollment => ({
  nativeToken: "t".repeat(64),
  ownerId: "owner",
  deviceId: "device",
  principalId: "device:device",
});

function signal(partial: Partial<NativeCallSignal>): NativeCallSignal {
  return {
    id: partial.id ?? "signal",
    callId: partial.callId ?? "call",
    conversationId: partial.conversationId ?? "conversation",
    attempt: partial.attempt ?? 1,
    kind: partial.kind ?? "ring",
    title: partial.title ?? "title",
    mode: "call",
    expiresAt: partial.expiresAt ?? Date.now() + 60000,
  };
}

function system(): CallSystemPort & { events: string[] } {
  const events: string[] = [];
  return {
    events,
    ownership: () => "system",
    reportIncoming: async (id) => void events.push(`ring:${id}`),
    join: async (id) => void events.push(`join:${id}`),
    end: async (id, reason) => void events.push(`end:${id}:${reason}`),
  };
}

function adapter(): PersonaAdapter {
  return {
    capabilities: async () => [],
    execute: async () => ({
      status: "failed",
      error: { code: "unsupported", message: "unused" },
    }),
  };
}

function journal(): ExecutionJournal {
  return {
    reserve: async () => null,
    finish: async () => {},
    pending: async () => [],
    acknowledge: async () => {},
  };
}

function client(): NativeHostClient & {
  mutates: { operation: string; input: Record<string, unknown> }[];
  queries: { operation: string; input: Record<string, unknown> }[];
  setSignals(value: unknown[]): void;
} {
  const mutates: { operation: string; input: Record<string, unknown> }[] = [];
  const queries: { operation: string; input: Record<string, unknown> }[] = [];
  let signals: unknown[] = [];
  return {
    mutates,
    queries,
    setSignals: (value) => {
      signals = value;
    },
    personaQuery: async (_module, operation, input = {}) => {
      queries.push({ operation, input: input as Record<string, unknown> });
      if (operation === "calls.signals") return signals as PersonaJson;
      return {} as PersonaJson;
    },
    personaMutate: async (_module, operation, input = {}) => {
      mutates.push({ operation, input: input as Record<string, unknown> });
      if (operation === "register")
        return { revision: 1, ownerId: "owner", deviceId: "device" } as PersonaJson;
      if (operation === "connect") return { revision: 1 } as PersonaJson;
      if (operation === "nextConfirmation" || operation === "claim") return null as PersonaJson;
      return {} as PersonaJson;
    },
  };
}

function runner(
  c: NativeHostClient,
  options: {
    calls?: NativeHostRunner["input"]["calls"];
    screen?: NativeHostRunner["input"]["screen"];
    video?: NativeHostRunner["input"]["video"];
  } = {},
) {
  return new NativeHostRunner({
    client: c,
    enrollment: enrollment(),
    name: "phone",
    platform: "ios",
    adapter: adapter(),
    journal: journal(),
    healthOptIn: false,
    foreground: () => true,
    confirm: async () => false,
    signal: new AbortController().signal,
    onError: () => {},
    ...options,
  });
}

describe("native host runner", () => {
  it("registers calls and builds a nativeToken-augmented consumer", async () => {
    const c = client();
    const r = runner(c, {
      calls: {
        system: system(),
        onVoiceStart: async () => true,
        onVoiceStop: async () => {},
        register: { ringing: true, voice: true, notifications: false },
      },
    });
    await r.start();
    const register = c.mutates.find((m) => m.operation === "calls.register");
    expect(register?.input).toMatchObject({ ringing: true, voice: true, notifications: false });
    expect(register?.input.nativeToken).toBe(enrollment().nativeToken);
    expect(r.callConsumer).toBeDefined();
    await r.stop();
  });

  it("consumes an incoming ring through the token-augmented client", async () => {
    const c = client();
    const sys = system();
    const r = runner(c, {
      calls: { system: sys, onVoiceStart: async () => true, onVoiceStop: async () => {} },
    });
    await r.start();
    c.setSignals([signal({ id: "ring", kind: "ring" })]);
    await r.tick();
    expect(sys.events).toContain("ring:call");
    expect(
      c.queries.some(
        (q) => q.operation === "calls.signals" && q.input.nativeToken === enrollment().nativeToken,
      ),
    ).toBe(true);
    expect(c.mutates.some((m) => m.operation === "calls.respond")).toBe(true);
    await r.stop();
  });

  it("stop disconnects and drops the call consumer", async () => {
    const c = client();
    const r = runner(c, {
      calls: { system: system(), onVoiceStart: async () => true, onVoiceStop: async () => {} },
    });
    await r.start();
    expect(r.callConsumer).toBeDefined();
    await r.stop();
    expect(r.callConsumer).toBeUndefined();
    expect(c.mutates.some((m) => m.operation === "disconnect")).toBe(true);
  });

  it("defaults screen transport to deny and binds the provided authorize port", async () => {
    const c = client();
    const denied = runner(c);
    await denied.start();
    expect(() =>
      denied.screenTransport.enqueue("screen.capture", "k", new Uint8Array([1])),
    ).toThrow();
    await denied.stop();

    const sinks: ScreenPacketFrame[] = [];
    const bound = runner(client(), {
      screen: {
        authorize: (operation) => operation === "screen.capture",
        sink: async (frame) => void sinks.push(frame),
        maxBytes: 1024,
        maxFrames: 2,
      },
    });
    await bound.start();
    bound.screenTransport.enqueue("screen.capture", "k", new Uint8Array([1, 2]));
    expect(bound.screenTransport.pendingBytes).toBe(2);
    expect(() => bound.screenTransport.enqueue("screen.input", "k", new Uint8Array([1]))).toThrow(
      /authority/i,
    );
    await bound.screenTransport.flush();
    expect(sinks).toHaveLength(1);
    await bound.stop();
  });

  it("derives a video attachment plan from native estimates and cap", () => {
    const r = runner(client(), {
      video: {
        cap: 200 << 20,
        estimates: [
          { preset: "AVAssetExportPreset1920x1080", bytes: 100 << 20 },
          { preset: "AVAssetExportPreset1280x720", bytes: 300 << 20 },
        ],
      },
    });
    expect(r.videoAttachmentPlan()).toEqual({
      supported: true,
      presets: ["AVAssetExportPreset1920x1080"],
    });
    expect(r.videoFits(100 << 20)).toBe(true);
    expect(r.videoFits(300 << 20)).toBe(false);

    expect(runner(client()).videoAttachmentPlan()).toEqual({
      supported: false,
      reason: "unsupported",
    });
    expect(
      runner(client(), {
        video: {
          cap: 200 << 20,
          estimates: [{ preset: "AVAssetExportPreset1920x1080", bytes: 300 << 20 }],
        },
      }).videoAttachmentPlan(),
    ).toEqual({ supported: false, reason: "exceeds_cap" });
  });
});
