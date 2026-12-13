import { describe, expect, test } from "vitest";

describe("Persona UI operation boundary", () => {
  test("latest capabilities never enable unrelated effects or native device-role approvals", async () => {
    const { operationAvailable: available } = await import("./rpc");
    expect(
      available("personal-media", "recordings.transcribe", {
        storage: true,
        mediaEffects: true,
        mediaSummary: true,
      }),
    ).toBe(false);
    expect(available("personal-media", "recordings.transcribe", { mediaTranscription: true })).toBe(
      true,
    );
    expect(available("personal-media", "reviews.voice", { mediaVoiceArtifact: true })).toBe(true);
    expect(available("personal-media", "reviews.schedule", { mediaSummary: true })).toBe(false);
    expect(available("extension-compatibility", "preview", { extensionExecution: true })).toBe(
      false,
    );
    expect(available("extension-compatibility", "preview", { extensionMarket: true })).toBe(true);
    expect(available("domains", "health.createIntake", { storage: true })).toBe(false);
    expect(available("domains", "health.createIntake", { health: true })).toBe(true);
    expect(available("native-host", "enroll", { storage: true })).toBe(true);
    expect(available("native-host", "confirm", { nativeBridge: true })).toBe(false);
    expect(available("personal-experience", "actions.deliver", { experienceSend: true })).toBe(
      false,
    );
    expect(available("personal-experience", "actions.deliver", { experienceActions: true })).toBe(
      true,
    );
    expect(available("connector-runtime", "sendMail", { mailSend: true })).toBe(true);
  });
  test("retries normalize creation IDs but never collapse different existing entities", async () => {
    const { intentFingerprint } = await import("./rpc");
    const a = "direction-11111111-1111-4111-8111-111111111111";
    const b = "direction-22222222-2222-4222-8222-222222222222";
    expect(intentFingerprint("directions.create", { id: a, title: "方向" })).toBe(
      intentFingerprint("directions.create", { id: b, title: "方向" }),
    );
    expect(
      intentFingerprint("directions.update", { id: a, title: "方向", expectedVersion: 1 }),
    ).not.toBe(
      intentFingerprint("directions.update", { id: b, title: "方向", expectedVersion: 1 }),
    );
  });
  test("rejects non-finite nested values instead of silently sending null", async () => {
    const { validateRequest } = await import("./rpc");
    expect(() =>
      validateRequest("domains", "mutate", "pages.patch", { elements: [{ key: "a", value: NaN }] }),
    ).toThrow(/有限/);
  });
  test("decodes ordered export bytes and refuses truncated or corrupt payloads", async () => {
    const rpc = await import("./rpc");
    expect("decodeExportBytes" in rpc).toBe(true);
    const decode = (rpc as unknown as { decodeExportBytes(value: unknown): Uint8Array })
      .decodeExportBytes;
    expect([...decode({ 1: 75, 0: 80 })]).toEqual([80, 75]);
    expect([...decode([80, 75])]).toEqual([80, 75]);
    expect(() => decode({ 0: 80, 2: 75 })).toThrow();
    expect(() => decode([256])).toThrow();
    expect(() => decode({ data: "unknown format" })).toThrow();
  });
  test("requires host capability and never invents native, extension or lease operations", async () => {
    const module = await import("./rpc").catch(() => null);
    expect(module, "Persona UI request policy has not been implemented").not.toBeNull();
    if (!module) return;
    expect(module.operationAvailable("device-tools", "confirm", { storage: true })).toBe(false);
    expect(
      module.operationAvailable("extension-compatibility", "start", {
        storage: true,
      }),
    ).toBe(false);
    expect(
      module.operationAvailable("execution-mesh", "lease", {
        meshExecution: true,
      }),
    ).toBe(false);
    expect(
      module.operationAvailable("personal-tasks", "launch", {
        taskExecution: false,
      }),
    ).toBe(false);
    expect(
      module.operationAvailable("personal-tasks", "createTodo", {
        storage: true,
      }),
    ).toBe(true);
    expect(
      module.operationAvailable("personal-media", "reviews.day", {
        mediaEffects: false,
      }),
    ).toBe(false);
  });
  test("rejects identity injection and reports invalid lanes before sending", async () => {
    const module = await import("./rpc").catch(() => null);
    expect(module, "Persona UI request policy has not been implemented").not.toBeNull();
    if (!module) return;
    expect(() =>
      module.validateRequest("inbox", "mutate", "reply", { ownerId: "other" }),
    ).toThrow();
    expect(() => module.validateRequest("inbox", "query", "batchDone", {})).toThrow();
    expect(() =>
      module.validateRequest("inbox", "mutate", "batchDone", {
        actionId: "a",
        targets: [{ key: "k", expectedVersion: "v" }],
      }),
    ).not.toThrow();
  });
});
