import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import { openDaemonDatabase } from "../database/index.js";
import { NativeAdmission, nativeAdmissionSchema } from "./native-admission.js";

test("device enrollment is durable, owner scoped, role bound, nonce single use and source revocable", () => {
  const root = mkdtempSync(join(tmpdir(), "native-admission-"));
  const database = openDaemonDatabase({
    path: join(root, "test.db"),
    modules: [nativeAdmissionSchema],
    logger: pino({ level: "silent" }),
  });
  let active = true;
  const source = { principalId: "owner", allows: () => active };
  const admission = new NativeAdmission(database, () => true);
  try {
    const pair = admission.enroll(source, { name: "Phone", platform: "ios", role: "device" });
    expect(() => admission.redeem(source, pair)).toThrow(/approved/);
    expect(() =>
      admission.approve(
        { ...source, principalId: "other" },
        { ...pair, role: "device", allow: true },
      ),
    ).toThrow();
    expect(() => admission.approve(source, { ...pair, role: "owner", allow: true })).toThrow();
    admission.approve(source, { ...pair, role: "device", allow: true });
    const restored = new NativeAdmission(database, () => true);
    const enrolled = restored.redeem(source, pair);
    expect(enrolled.principalId).not.toBe("owner");
    expect(() => restored.redeem(source, pair)).toThrow();
    const principal = restored.bind(source, enrolled.nativeToken);
    expect(restored.resolve(principal)).toEqual({ ownerId: "owner", deviceId: enrolled.deviceId });
    expect(() =>
      restored.bind({ ...source, principalId: "other" }, enrolled.nativeToken),
    ).toThrow();
    active = false;
    expect(restored.resolve(principal)).toBeNull();
    expect(restored.sweep()).toEqual([principal]);
    expect(
      database.read((sql) =>
        sql.get<{ role: string }>(
          "SELECT role FROM persona_native_pairs WHERE pair_id=?",
          pair.pairId,
        ),
      )?.role,
    ).toBe("device");
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("advanced native claims require owner Agent permission, exact foreground confirmation, and receipt fences", () => {
  const root = mkdtempSync(join(tmpdir(), "native-claims-"));
  const database = openDaemonDatabase({
    path: join(root, "test.db"),
    modules: [nativeAdmissionSchema],
    logger: pino({ level: "silent" }),
  });
  let permitted = true;
  const source = { principalId: "owner", allows: () => true };
  const admission = new NativeAdmission(database, () => permitted);
  try {
    const pair = admission.enroll(source, { name: "Phone", platform: "ios", role: "device" });
    admission.approve(source, { ...pair, role: "device", allow: true });
    const enrollment = admission.redeem(source, pair);
    const p = admission.bind(source, enrollment.nativeToken);
    admission.register(p, {
      name: "Phone",
      platform: "ios",
      capabilities: ["maps.navigate", "health.types"],
      healthOptIn: false,
    });
    expect(() =>
      admission.enqueue(source, {
        requestId: "health",
        agentId: "a",
        permissionId: "p",
        deviceId: enrollment.deviceId,
        deadline: Date.now() + 60000,
        call: { tool: "health.types", args: {} },
      }),
    ).toThrow(/capability/);
    admission.enqueue(source, {
      requestId: "map",
      agentId: "a",
      permissionId: "p",
      deviceId: enrollment.deviceId,
      deadline: Date.now() + 60000,
      call: { tool: "maps.navigate", args: { latitude: 1, longitude: 2 } },
    });
    expect(admission.claim(p)).toBeNull();
    const confirmation = admission.nextConfirmation(p)!;
    expect(() =>
      admission.confirm(p, { ...confirmation, allow: true, foreground: false }),
    ).toThrow();
    admission.confirm(p, { ...confirmation, allow: true, foreground: true });
    const claim = admission.claim(p)!;
    expect(claim.call.tool).toBe("maps.navigate");
    permitted = false;
    admission.sweep();
    expect(admission.get(source, "map").state).toBe("unknown");
    expect(() =>
      admission.receipt(p, {
        requestId: claim.requestId,
        revision: claim.revision,
        claimId: claim.claimId,
        resultId: "result",
        status: "succeeded",
        output: {},
      }),
    ).toThrow();
    const receipt = {
      requestId: claim.requestId,
      revision: claim.revision,
      claimId: claim.claimId,
      resultId: "result",
      status: "failed",
      error: { code: "unavailable", message: "Native wait cancelled" },
    };
    expect(admission.receipt(p, receipt)).toHaveProperty("ack.resultId", "result");
    expect(admission.get(source, "map").state).toBe("unknown");
    expect(admission.receipt(p, receipt)).toHaveProperty("ack.resultId", "result");
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("owner can restore advertised capabilities and separately grant Health without registration bypass", () => {
  const root = mkdtempSync(join(tmpdir(), "native-capabilities-"));
  const database = openDaemonDatabase({
    path: join(root, "test.db"),
    modules: [nativeAdmissionSchema],
    logger: pino({ level: "silent" }),
  });
  const source = { principalId: "owner", allows: () => true };
  const admission = new NativeAdmission(database, () => true);
  try {
    const pair = admission.enroll(source, { name: "Phone", platform: "ios", role: "device" });
    admission.approve(source, { ...pair, role: "device", allow: true });
    const enrollment = admission.redeem(source, pair);
    const principal = admission.bind(source, enrollment.nativeToken);
    const advertised = {
      name: "Phone",
      platform: "ios",
      capabilities: ["maps.search", "health.types"],
      healthOptIn: false,
    };
    admission.register(principal, advertised);
    expect(
      admission.setCapabilities(source, {
        deviceId: enrollment.deviceId,
        revision: 1,
        capabilities: ["maps.search", "health.types"],
        healthOptIn: true,
      }),
    ).toEqual({ revision: 2 });
    admission.setCapabilities(source, {
      deviceId: enrollment.deviceId,
      revision: 2,
      capabilities: [],
      healthOptIn: false,
    });
    const registration = admission.register(principal, { ...advertised, healthOptIn: true });
    expect(registration.capabilities).toEqual([]);
    expect(registration.healthOptIn).toBe(false);
    expect(() =>
      admission.setCapabilities(source, {
        deviceId: enrollment.deviceId,
        revision: 4,
        capabilities: ["alarms.list"],
        healthOptIn: false,
      }),
    ).toThrow(/advertised/);
    admission.setCapabilities(source, {
      deviceId: enrollment.deviceId,
      revision: 4,
      capabilities: ["maps.search", "health.types"],
      healthOptIn: true,
    });
    expect(admission.devices(source)[0].registration.capabilities).toEqual([
      "maps.search",
      "health.types",
    ]);
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});
