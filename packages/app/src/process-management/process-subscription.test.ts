import { expect, it, vi } from "vitest";
import { enqueueProcessSubscription } from "./process-subscription";

vi.mock("@getpaseo/client", () => ({
  manageProcess: async (
    client: { requestProcessManagement: (action: unknown) => Promise<{ result: unknown }> },
    action: unknown,
  ) => (await client.requestProcessManagement(action)).result,
}));

it("orders late setup, teardown and remount setup on the same host client", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const result = { processes: [], capabilities: { platform: "darwin", autoStart: true } };
  const requestProcessManagement = vi
    .fn()
    .mockImplementationOnce(async () => {
      await pending;
      return { requestId: "first", result, error: null };
    })
    .mockResolvedValue({ requestId: "next", result, error: null });
  const client = { requestProcessManagement };
  const first = enqueueProcessSubscription(client, true);
  const stop = enqueueProcessSubscription(client, false);
  const remount = enqueueProcessSubscription(client, true);
  await vi.waitFor(() => expect(requestProcessManagement).toHaveBeenCalledTimes(1));
  release();
  await Promise.all([first, stop, remount]);
  expect(requestProcessManagement.mock.calls.map(([action]) => action.subscribe)).toEqual([
    true,
    false,
    true,
  ]);
});

it("continues teardown after a failed setup without blocking other hosts", async () => {
  const result = { processes: [], capabilities: { platform: "darwin", autoStart: true } };
  const failing = {
    requestProcessManagement: vi
      .fn()
      .mockRejectedValueOnce(new Error("disconnected"))
      .mockResolvedValue({ requestId: "stop", result, error: null }),
  };
  const other = {
    requestProcessManagement: vi
      .fn()
      .mockResolvedValue({ requestId: "other", result, error: null }),
  };
  const setup = enqueueProcessSubscription(failing, true);
  const teardown = enqueueProcessSubscription(failing, false);
  await expect(setup).rejects.toThrow("disconnected");
  await expect(enqueueProcessSubscription(other, true)).resolves.toEqual(result);
  await expect(teardown).resolves.toEqual(result);
});
