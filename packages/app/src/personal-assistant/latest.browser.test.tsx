import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { rpcFixture, mountComponent } from "./rpc-fixture";
afterEach(cleanup);
test("health requires explicit binding then sends typed versioned records through real RPC client", async () => {
  const { Domains } = await import("./domains");
  const f = rpcFixture({
    "domains/health.grants": [],
    "domains/health.summary": { waterMl: 0, proteinG: 0, workoutMinutes: 0, workoutCount: 0 },
  });
  mountComponent(<Domains />, f, { storage: true, health: true });
  fireEvent.click(screen.getByRole("button", { name: "健康" }));
  const amount = await screen.findByLabelText("摄入量");
  fireEvent.change(amount, { target: { value: "250" } });
  fireEvent.click(screen.getByRole("button", { name: "记录饮水" }));
  await waitFor(() =>
    expect(f.send).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({
          payload: expect.objectContaining({
            module: "domains",
            operation: "health.createIntake",
            input: expect.objectContaining({
              amount: 250,
              unit: "ml",
              kind: "water",
              expectedVersion: 0,
            }),
          }),
        }),
      }),
    ),
  );
});
test("health cannot read or write when only ordinary storage is installed", async () => {
  const { Domains } = await import("./domains");
  const f = rpcFixture();
  mountComponent(<Domains />, f);
  fireEvent.click(screen.getByRole("button", { name: "健康" }));
  await screen.findByText(/缺少明确健康授权绑定/);
  expect(
    f.send.mock.calls.some(([v]) =>
      (v.message.payload as { operation: string }).operation.startsWith("health."),
    ),
  ).toBe(false);
});
test("signed extension preview rejection stays visible and does not commit", async () => {
  const { Extensions } = await import("./extensions");
  const f = rpcFixture({
    "extension-compatibility/preview": () => {
      throw Object.assign(new Error("Signature denied"), { code: "FORBIDDEN" });
    },
  });
  mountComponent(<Extensions />, f, { storage: true, extensionMarket: true });
  for (const [label, value] of [
    ["软件包 ID", "demo"],
    ["签名目录（Base64）", "e30="],
    ["目录签名（Base64）", "YWJj"],
    ["可信密钥 ID", "key1"],
  ])
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "验证签名并预览" }));
  await screen.findByText(/FORBIDDEN.*Signature denied/);
  expect(
    f.send.mock.calls.some(
      ([v]) => (v.message.payload as { operation: string }).operation === "commit",
    ),
  ).toBe(false);
});
test("native owner admission exposes enrolled devices but never native foreground confirmation", async () => {
  const { PersonaDevices } = await import("../device-tools/persona-devices");
  const f = rpcFixture({
    "native-host/devices": [
      {
        deviceId: "phone1",
        revision: 3,
        online: true,
        revoked: false,
        registration: {
          name: "Personal phone",
          platform: "ios",
          capabilities: ["health.summary"],
          healthOptIn: true,
        },
        advertisedCapabilities: ["health.summary"],
      },
    ],
    "native-host/enroll": { pairId: "pair1", nonce: "a".repeat(64) },
  });
  mountComponent(<PersonaDevices />, f);
  await screen.findByText(/Personal phone.*修订/);
  fireEvent.change(screen.getByLabelText("配对设备名称"), { target: { value: "My phone" } });
  fireEvent.click(screen.getByRole("button", { name: "创建设备配对" }));
  await screen.findByText(/pair1/);
  expect(
    f.send.mock.calls.some(([v]) =>
      ["confirm", "nextConfirmation", "claim", "receipt"].includes(
        (v.message.payload as { operation: string }).operation,
      ),
    ),
  ).toBe(false);
});
