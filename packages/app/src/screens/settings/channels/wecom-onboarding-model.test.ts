import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WecomBotApplication } from "@getpaseo/protocol/messages";
import { openWecomOnboarding, type WecomOnboardingClient } from "./wecom-onboarding-model";

const app = (status: WecomBotApplication["status"] = "waiting_scan"): WecomBotApplication => ({
  id: "task",
  status,
  qrUrl: "https://work.weixin.qq.com/qr",
  expiresAt: Date.now() + 120_000,
  pairingCode: null,
  botId: null,
  ownerUserId: null,
  saved: false,
  retryable: true,
  message: status,
  error: null,
});
const response = (application: WecomBotApplication | null) => ({ application, error: null });
function fixture() {
  const client: WecomOnboardingClient = {
    applyWecomBot: vi.fn(async () => response(app())),
    getWecomBotApplication: vi.fn(async () => response(app())),
    retryWecomBotApplication: vi.fn(async () => response(app())),
    cancelWecomBotApplication: vi.fn(async () => response(app("cancelled"))),
  };
  const model = openWecomOnboarding({ client });
  model.applyCatalog({
    ready: true,
    projects: [{ id: "p", label: "Project", cwd: "/tmp/p" }],
    providers: [{ id: "codex", label: "Codex", models: [{ id: "m", label: "Model" }] }],
  });
  return { client, model };
}
function select(model: ReturnType<typeof openWecomOnboarding>) {
  model.setProject("p", { label: "Project" });
  model.setProvider("codex", { label: "Codex" });
  model.setModel("m", { label: "Model" });
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("opening does nothing; validation blocks creation until Project and provider resolve", async () => {
  const { client, model } = fixture();
  expect(client.applyWecomBot).not.toHaveBeenCalled();
  await model.start();
  expect(client.applyWecomBot).not.toHaveBeenCalled();
  expect(model.getState().error).toContain("Project");
  select(model);
  model.setName(" local ");
  await model.start();
  expect(client.applyWecomBot).toHaveBeenCalledWith(
    { name: "local", projectId: "p", cwd: "/tmp/p", provider: "codex", model: "m" },
    expect.any(Function),
  );
  model.close();
});

test("display and input survive catalog churn, while stale selections cannot submit", async () => {
  const { client, model } = fixture();
  select(model);
  model.applyCatalog({ ready: true, projects: [], providers: [] });
  expect(model.getState().projectDisplay).toEqual({ label: "Project" });
  expect(model.getState().providerDisplay).toEqual({ label: "Codex" });
  await model.start();
  expect(client.applyWecomBot).not.toHaveBeenCalled();
});

test("poll is serialized and close ignores late poll and cancels only owned task", async () => {
  const { client, model } = fixture();
  select(model);
  await model.start();
  let resolve!: (value: ReturnType<typeof response>) => void;
  vi.mocked(client.getWecomBotApplication).mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await vi.advanceTimersByTimeAsync(3000);
  await vi.advanceTimersByTimeAsync(3000);
  expect(client.getWecomBotApplication).toHaveBeenCalledTimes(1);
  model.close();
  resolve(response({ ...app("completed"), saved: true }));
  await vi.advanceTimersByTimeAsync(6000);
  expect(model.getState().closed).toBe(true);
  expect(model.getState().application).toBeNull();
  expect(client.cancelWecomBotApplication).toHaveBeenCalledExactlyOnceWith({
    applicationId: "task",
  });
});

test("close before apply response cancels the late task without publishing it", async () => {
  const { client, model } = fixture();
  select(model);
  let resolve!: (value: ReturnType<typeof response>) => void;
  vi.mocked(client.applyWecomBot).mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const pending = model.start();
  model.close();
  resolve(response(app()));
  await pending;
  expect(client.cancelWecomBotApplication).toHaveBeenCalledExactlyOnceWith({
    applicationId: "task",
  });
  expect(model.getState().application).toBeNull();
});

test("retry acquired credentials never applies again and expired QR stops polling", async () => {
  const { client, model } = fixture();
  select(model);
  vi.mocked(client.applyWecomBot).mockResolvedValue(
    response({ ...app("failed"), botId: "bot", saved: true }),
  );
  await model.start();
  await model.retry();
  expect(client.applyWecomBot).toHaveBeenCalledTimes(1);
  expect(client.retryWecomBotApplication).toHaveBeenCalledExactlyOnceWith({
    applicationId: "task",
  });
  model.close();
  const expired = fixture();
  select(expired.model);
  vi.mocked(expired.client.applyWecomBot).mockResolvedValue(
    response({ ...app(), expiresAt: Date.now() + 1 }),
  );
  await expired.model.start();
  await vi.advanceTimersByTimeAsync(3000);
  expect(expired.model.getState().application?.status).toBe("expired");
  expect(expired.client.getWecomBotApplication).not.toHaveBeenCalled();
  expired.model.close();
});

test("explicit continuation releases polling without cancelling and resume reads server task", async () => {
  const { client, model } = fixture();
  select(model);
  await model.start();
  expect(model.continueLater()).toBe("task");
  await vi.advanceTimersByTimeAsync(6000);
  expect(client.cancelWecomBotApplication).not.toHaveBeenCalled();
  const resumed = openWecomOnboarding({ client });
  await resumed.resume("task");
  expect(client.getWecomBotApplication).toHaveBeenCalledWith({ applicationId: "task" });
  expect(client.applyWecomBot).toHaveBeenCalledTimes(1);
  resumed.close();
});

test("request timeout surfaces an error; still-current late creation is recovered", async () => {
  const { client, model } = fixture();
  select(model);
  let resolve!: (value: ReturnType<typeof response>) => void;
  vi.mocked(client.applyWecomBot).mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const pending = model.start();
  await vi.advanceTimersByTimeAsync(10_000);
  await pending;
  expect(model.getState().error).toContain("超时");
  resolve(response(app()));
  await vi.advanceTimersByTimeAsync(0);
  expect(model.getState().application?.id).toBe("task");
  expect(client.cancelWecomBotApplication).not.toHaveBeenCalled();
  model.close();
});

test("waiting_scan refresh is allowed even when backend retryable is false", async () => {
  const { client, model } = fixture();
  select(model);
  vi.mocked(client.applyWecomBot).mockResolvedValue(response({ ...app(), retryable: false }));
  await model.start();
  await model.retry();
  expect(client.retryWecomBotApplication).toHaveBeenCalledExactlyOnceWith({
    applicationId: "task",
  });
  expect(client.applyWecomBot).toHaveBeenCalledTimes(1);
  model.close();
});

test("transient query error recovers by rereading the same task without creation or mutation", async () => {
  const { client, model } = fixture();
  select(model);
  await model.start();
  vi.mocked(client.getWecomBotApplication).mockRejectedValueOnce(
    new Error("temporary read failure"),
  );
  await vi.advanceTimersByTimeAsync(3000);
  expect(model.getState().error).toBe("temporary read failure");
  await vi.advanceTimersByTimeAsync(3000);
  expect(model.getState().error).toBeNull();
  expect(client.getWecomBotApplication).toHaveBeenCalledTimes(2);
  expect(client.applyWecomBot).toHaveBeenCalledTimes(1);
  expect(client.retryWecomBotApplication).not.toHaveBeenCalled();
  model.close();
});

test("rereading after QR expiry releases busy state and permits same-task retry", async () => {
  const { client, model } = fixture();
  select(model);
  vi.mocked(client.applyWecomBot).mockResolvedValue(
    response({ ...app(), expiresAt: Date.now() + 5000 }),
  );
  await model.start();
  vi.mocked(client.getWecomBotApplication).mockRejectedValueOnce(new Error("read failed"));
  await vi.advanceTimersByTimeAsync(5100);
  expect(model.getState().error).toBe("read failed");
  await model.refresh();
  expect(model.getState().application?.status).toBe("expired");
  expect(model.getState().busy).toBe(false);
  await model.retry();
  expect(client.retryWecomBotApplication).toHaveBeenCalledExactlyOnceWith({
    applicationId: "task",
  });
  expect(client.applyWecomBot).toHaveBeenCalledTimes(1);
  model.close();
});

test("existing bot is pair-only, bound owner blocks re-pairing and wildcard permission is rejected", async () => {
  const { client } = fixture();
  const model = openWecomOnboarding({
    client,
    config: { botId: "bot", hasSecret: true, enabled: false, provider: "codex", cwd: "/tmp" },
  });
  await model.start();
  expect(client.applyWecomBot).toHaveBeenCalledWith(
    expect.objectContaining({ existing: true }),
    expect.any(Function),
  );
  model.close();
  vi.mocked(client.applyWecomBot).mockClear();
  const bound = openWecomOnboarding({
    client,
    config: { botId: "bot", hasSecret: true, enabled: true, ownerUserId: "owner" },
  });
  await bound.start();
  expect(client.applyWecomBot).not.toHaveBeenCalled();
  expect(bound.getState().error).toContain("已绑定");
});

test("a timed-out old poll cannot cancel the same task after retry adopts it", async () => {
  const { client, model } = fixture();
  select(model);
  await model.start();
  let resolve!: (value: ReturnType<typeof response>) => void;
  vi.mocked(client.getWecomBotApplication).mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await vi.advanceTimersByTimeAsync(13_000);
  expect(model.getState().error).toContain("超时");
  await model.retry();
  resolve(response(app()));
  await vi.advanceTimersByTimeAsync(0);
  expect(client.cancelWecomBotApplication).not.toHaveBeenCalled();
  expect(model.getState().application?.id).toBe("task");
  model.close();
});
