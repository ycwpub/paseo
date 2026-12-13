import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import { openDaemonDatabase } from "../database/index.js";
import { personaParitySchemas } from "./runtime.js";
import { NativeAdmission } from "./native-admission.js";
import { UrgentCallService } from "../personal-media/urgent-calls.js";
import { PersonalMediaStore } from "../personal-media/store.js";
import { NativeSessionCalls } from "./call-host.js";

test("only enrolled devices ring, first answer wins, voice readiness confirms pickup and notifications acknowledge fallback", async () => {
  const root = mkdtempSync(join(tmpdir(), "call-host-"));
  const database = openDaemonDatabase({
    path: join(root, "daemon.db"),
    modules: personaParitySchemas,
    logger: pino({ level: "silent" }),
  });
  const authority = { principalId: "owner", allows: () => true };
  const admission = new NativeAdmission(database, () => true);
  let service: UrgentCallService;
  const bridge = new NativeSessionCalls({
    database,
    admission: () => admission,
    calls: () => service,
    assertOwner: () => {},
    assertConversation: (_owner, conversation) => {
      if (conversation !== "original") throw new Error("Not original");
    },
    receiptTimeoutMs: 1000,
  });
  service = new UrgentCallService(new PersonalMediaStore(database), bridge);
  const device = () => {
    const pair = admission.enroll(authority, { name: "Phone", platform: "ios", role: "device" });
    admission.approve(authority, { ...pair, role: "device", allow: true });
    const credential = admission.redeem(authority, pair);
    const principal = admission.bind(authority, credential.nativeToken);
    bridge.register(principal, { ringing: true, voice: true, notifications: true });
    return principal;
  };
  try {
    const first = device(),
      second = device();
    service.createRule({
      ownerId: "owner",
      id: "rule",
      enabled: true,
      timezone: "UTC",
      minSeverity: 1,
      maxAttempts: 2,
      dailyLimit: 10,
      spacingMs: 1000,
      ringTimeoutMs: 1000,
    });
    service.create({
      ownerId: "owner",
      id: "call",
      ruleId: "rule",
      title: "Matter",
      severity: 2,
      key: "call",
    });
    bridge.bind(authority, { id: "call", conversationId: "original" });
    const dispatch = service.dispatch("owner", "call");
    await expect.poll(() => bridge.signals(first).find((s) => s.kind === "ring")).toBeDefined();
    const ring = bridge.signals(first).find((s) => s.kind === "ring")!;
    expect(ring).toMatchObject({ conversationId: "original", mode: "call" });
    expect(service.get("owner", "call").state).toBe("dispatching");
    await bridge.respond(first, { signalId: ring.id, eventId: "ring", event: "ringing" });
    expect((await dispatch).state).toBe("ringing");
    const other = bridge.signals(second).find((s) => s.kind === "ring")!;
    await bridge.respond(first, { signalId: ring.id, eventId: "answer", event: "answered" });
    await expect(
      bridge.respond(second, { signalId: other.id, eventId: "answer2", event: "answered" }),
    ).rejects.toThrow();
    expect(service.get("owner", "call").state).toBe("ringing");
    const voice = bridge.signals(first).find((s) => s.kind === "voice.start")!;
    await expect(
      bridge.respond(second, { signalId: voice.id, eventId: "spoof", event: "voice.ready" }),
    ).rejects.toThrow();
    await bridge.respond(first, { signalId: voice.id, eventId: "ready", event: "voice.ready" });
    await bridge.respond(first, {
      signalId: voice.id,
      eventId: "ready-recovered",
      event: "voice.ready",
    });
    expect(service.get("owner", "call")).toMatchObject({
      state: "picked_up",
      pickupDeviceId: first.slice(7),
    });
    expect(bridge.state(authority, { id: "call" }).state).toBe("connected");
    await bridge.respond(first, { signalId: voice.id, eventId: "end", event: "ended" });
    await bridge.respond(first, { signalId: voice.id, eventId: "end-recovered", event: "ended" });
    expect(service.get("owner", "call").state).toBe("completed");
    expect(() =>
      bridge.register("device:invented", { ringing: true, voice: true, notifications: true }),
    ).toThrow();
    expect(() => bridge.bind(authority, { id: "call", conversationId: "different" })).toThrow();
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("started calls time out, decline without retry, fall back only on native receipt and survive physical SQLite reopen", async () => {
  const root = mkdtempSync(join(tmpdir(), "call-reopen-"));
  const path = join(root, "daemon.db");
  const open = () =>
    openDaemonDatabase({ path, modules: personaParitySchemas, logger: pino({ level: "silent" }) });
  let database = open(),
    now = Date.now(),
    allowed = true;
  const authority = { principalId: "owner", allows: () => allowed };
  let admission: NativeAdmission, bridge: NativeSessionCalls, service: UrgentCallService;
  const setup = () => {
    admission = new NativeAdmission(
      database,
      () => true,
      () => now,
    );
    bridge = new NativeSessionCalls({
      database,
      admission: () => admission,
      calls: () => service,
      now: () => now,
      assertOwner: () => {
        if (!allowed) throw new Error("Revoked");
      },
      assertConversation: () => {},
      receiptTimeoutMs: 300,
    });
    service = new UrgentCallService(
      new PersonalMediaStore(database, () => new Date(now).toISOString()),
      bridge,
    );
  };
  setup();
  try {
    const pair = admission!.enroll(authority, { name: "Phone", platform: "ios", role: "device" });
    admission!.approve(authority, { ...pair, role: "device", allow: true });
    const credential = admission!.redeem(authority, pair);
    let principal = admission!.bind(authority, credential.nativeToken);
    bridge!.register(principal, { ringing: true, voice: true, notifications: true });
    service!.createRule({
      ownerId: "owner",
      id: "rule",
      enabled: true,
      timezone: "UTC",
      minSeverity: 1,
      maxAttempts: 2,
      dailyLimit: 10,
      spacingMs: 1000,
      ringTimeoutMs: 1000,
    });
    const start = async (id: string) => {
      service.create({ ownerId: "owner", id, ruleId: "rule", title: id, severity: 2, key: id });
      bridge.bind(authority, { id, conversationId: "original" });
      const dispatched = service.dispatch("owner", id);
      await expect
        .poll(() => bridge.signals(principal).find((s) => s.callId === id && s.kind === "ring"))
        .toBeDefined();
      const ring = bridge.signals(principal).find((s) => s.callId === id && s.kind === "ring")!;
      await bridge.respond(principal, {
        signalId: ring.id,
        eventId: `${id}-ring`,
        event: "ringing",
      });
      expect((await dispatched).state).toBe("ringing");
      return ring;
    };
    const ring = await start("decline");
    database.close();
    database = open();
    setup();
    expect(() => bridge!.signals(principal)).toThrow();
    principal = admission!.bind(authority, credential.nativeToken);
    await bridge!.respond(principal, {
      signalId: ring.id,
      eventId: "decline-ring",
      event: "ringing",
    });
    await expect(
      bridge!.respond(principal, { signalId: ring.id, eventId: "decline-ring", event: "answered" }),
    ).rejects.toThrow("identity changed");
    await bridge!.respond(principal, { signalId: ring.id, eventId: "declined", event: "declined" });
    expect(service!.get("owner", "decline")).toMatchObject({ state: "fallback", attempts: 1 });
    const stop = bridge!
      .signals(principal)
      .find((s) => s.callId === "decline" && s.kind === "ring.stop")!;
    await bridge!.respond(principal, {
      signalId: stop.id,
      eventId: "stopped",
      event: "signal.ack",
    });
    expect(bridge!.signals(principal).some((s) => s.id === stop.id)).toBe(false);
    const fallback = bridge!.sweep();
    await expect
      .poll(() => bridge.signals(principal).find((s) => s.callId === "decline" && s.attempt === 0))
      .toBeDefined();
    expect(service!.get("owner", "decline").fallbackState).toBe("claiming");
    const notification = bridge!
      .signals(principal)
      .find((s) => s.callId === "decline" && s.attempt === 0)!;
    await bridge!.respond(principal, {
      signalId: notification.id,
      eventId: "delivered",
      event: "notification.delivered",
    });
    await fallback;
    expect(service!.get("owner", "decline")).toMatchObject({
      state: "completed",
      fallbackState: "sent",
      attempts: 1,
    });
    now += 1000;
    const expired = await start("timeout");
    service!.create({
      ownerId: "owner",
      id: "queued",
      ruleId: "rule",
      title: "queued",
      severity: 2,
      key: "queued",
    });
    now += 1001;
    await bridge!.sweep();
    expect(service!.get("owner", "timeout")).toMatchObject({
      state: "pending",
      lastOutcome: "ring_timeout",
    });
    expect(
      bridge!.signals(principal).some((s) => s.callId === "timeout" && s.kind === "ring.stop"),
    ).toBe(true);
    expect(service!.get("owner", "queued").attempts).toBe(0);
    await expect(
      bridge!.respond(principal, { signalId: expired.id, eventId: "late", event: "answered" }),
    ).rejects.toThrow("Stale");
    allowed = false;
    expect(() => bridge!.signals(principal)).toThrow();
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("no native delivery receipt is never reported as a connected call or delivered fallback", async () => {
  const root = mkdtempSync(join(tmpdir(), "call-no-receipt-"));
  const database = openDaemonDatabase({
    path: join(root, "daemon.db"),
    modules: personaParitySchemas,
    logger: pino({ level: "silent" }),
  });
  const authority = { principalId: "owner", allows: () => true };
  const admission = new NativeAdmission(database, () => true);
  let service: UrgentCallService;
  const bridge = new NativeSessionCalls({
    database,
    admission: () => admission,
    calls: () => service,
    assertOwner: () => {},
    assertConversation: () => {},
    receiptTimeoutMs: 20,
  });
  service = new UrgentCallService(new PersonalMediaStore(database), bridge);
  try {
    const pair = admission.enroll(authority, { name: "Phone", platform: "ios", role: "device" });
    admission.approve(authority, { ...pair, role: "device", allow: true });
    const principal = admission.bind(authority, admission.redeem(authority, pair).nativeToken);
    bridge.register(principal, { ringing: true, voice: true, notifications: true });
    service.createRule({
      ownerId: "owner",
      id: "rule",
      enabled: true,
      timezone: "UTC",
      minSeverity: 1,
      maxAttempts: 2,
      dailyLimit: 10,
      spacingMs: 1000,
    });
    service.create({
      ownerId: "owner",
      id: "call",
      ruleId: "rule",
      title: "Matter",
      severity: 2,
      key: "call",
    });
    bridge.bind(authority, { id: "call", conversationId: "original" });
    expect(await service.dispatch("owner", "call")).toMatchObject({ state: "unknown" });
    expect(bridge.signals(principal).some((s) => s.kind === "voice.start")).toBe(false);
    await expect(
      bridge.fallback({ ownerId: "owner", callId: "call", title: "Matter", key: "fallback" }),
    ).rejects.toThrow("receipt unavailable");
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});
