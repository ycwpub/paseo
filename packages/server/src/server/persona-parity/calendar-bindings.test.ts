import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import { openDaemonDatabase } from "../database/index.js";
import { PersonaParityRuntime, personaParitySchemas } from "./runtime.js";
import { nativeCalendarReviews } from "./calendar-effects.js";

test("calendar lifecycle uses original requests, independent confirmation and durable event receipts", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "persona-calendar-"));
  const database = openDaemonDatabase({
    path: path.join(root, "daemon.db"),
    modules: personaParitySchemas,
    logger: pino({ level: "silent" }),
  });
  let name = "calendar.create",
    args: Record<string, unknown> = {};
  const runtime = new PersonaParityRuntime({
    root,
    database,
    native: {
      resolve: (p) => (p === "owner" ? { ownerId: "owner" } : null),
      allowsScope: () => true,
      allowsAgent: () => true,
    },
    nativeAgent: () => true,
  });
  const authority = { principalId: "owner", allows: () => true };
  await runtime.dispatch(
    {
      type: "persona.query.request",
      payload: { requestId: "authority", module: "device-tools", operation: "capabilities" },
    },
    authority,
  );
  const pair = runtime.nativeAdmission.enroll(authority, {
    name: "Fixture",
    platform: "ios",
    role: "device",
  });
  runtime.nativeAdmission.approve(authority, { ...pair, role: "device", allow: true });
  const enrolled = runtime.nativeAdmission.redeem(authority, pair),
    device = runtime.nativeAdmission.bind(authority, enrolled.nativeToken);
  runtime.devices.register(device, {
    name: "Fixture",
    platform: "ios",
    capabilities: ["calendar.create", "calendar.delete"],
  });
  runtime.devices.connect(device);
  const calendar = nativeCalendarReviews({
    runtime: () => runtime,
    agentId: "original",
    manager: {
      getAgent: () => ({ id: "original", labels: {} }) as never,
      getPendingPermissions: () => [{ id: "permission", kind: "tool", name, input: args }] as never,
    },
    assertAuthorized: (owner) => runtime.assertHostEffectAuthority(owner),
  });
  const execute = async (work: Promise<unknown>, output: Record<string, unknown>) => {
    await expect.poll(() => runtime.devices.nextConfirmation(device)).not.toBeNull();
    const confirmation = runtime.devices.nextConfirmation(device)!;
    expect(runtime.devices.claim(device)).toBeNull();
    runtime.devices.confirm(device, {
      requestId: confirmation.requestId,
      revision: confirmation.revision,
      confirmationId: confirmation.confirmationId,
      allow: true,
    });
    const claim = runtime.devices.claim(device)!;
    runtime.devices.receipt(device, {
      requestId: claim.requestId,
      revision: claim.revision,
      claimId: claim.claimId,
      resultId: `result-${name}`,
      status: "succeeded",
      output,
    });
    return work;
  };
  const input = {
    ownerId: "owner",
    key: "schedule",
    reviewId: "review",
    from: "2026-12-12T00:00:00Z",
    to: "2026-12-12T01:00:00Z",
  };
  try {
    await expect(calendar.schedule(input)).rejects.toThrow(/Exact original/);
    args = { title: "Review review", start: Date.parse(input.from), end: Date.parse(input.to) };
    const receipt = (await execute(calendar.schedule(input), { id: "original-event" })) as {
      receiptId: string;
    };
    expect(receipt.receiptId).toMatch(/^native-calendar:/);
    expect(await calendar.schedule(input)).toEqual(receipt);
    name = "calendar.delete";
    args = { id: "original-event" };
    await execute(
      calendar.cancelSchedule!({ ownerId: "owner", key: "cancel", receiptId: receipt.receiptId }),
      { deleted: true },
    );
    await expect(
      calendar.cancelSchedule!({ ownerId: "owner", key: "forged", receiptId: "unowned" }),
    ).rejects.toThrow(/owned/);
  } finally {
    await runtime.close();
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});
