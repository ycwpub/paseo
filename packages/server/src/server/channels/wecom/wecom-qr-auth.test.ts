import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.useRealTimers());
async function api() {
  const module = await import("./wecom-qr-auth.js").catch(() => null);
  expect(module, "native QR implementation").not.toBeNull();
  return module!;
}
const response = (data: unknown) => new Response(JSON.stringify({ errcode: 0, data }));

it("uses only official endpoints without redirects and polls at 3s", async () => {
  const { createWecomQrAuthorization } = await api();
  vi.useFakeTimers();
  const calls: URL[] = [];
  const fetcher: typeof fetch = async (input, options) => {
    expect(options?.redirect).toBe("error");
    calls.push(new URL(String(input)));
    if (calls.length === 1)
      return response({
        scode: "private-poll",
        auth_url: "https://work.weixin.qq.com/ai/qc/auth?x=1",
      });
    return calls.length === 2
      ? response({ status: "waiting" })
      : response({ status: "success", bot_info: { botid: "bot", secret: "private-secret" } });
  };
  const qr = await createWecomQrAuthorization({ fetch: fetcher });
  expect(qr.expiresAt - Date.now()).toBe(300000);
  expect(JSON.stringify(qr)).not.toContain("private-poll");
  const pending = qr.waitForCredentials();
  await vi.advanceTimersByTimeAsync(2999);
  expect(calls).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  await expect(pending).resolves.toEqual({ botId: "bot", secret: "private-secret" });
  expect(calls[0]?.pathname).toBe("/ai/qc/generate");
  expect(calls[1]?.pathname).toBe("/ai/qc/query_result");
  expect(calls.every((url) => url.origin === "https://work.weixin.qq.com")).toBe(true);
  qr.cancel();
});

it("rejects unsafe QR URLs and oversized streamed responses with local errors only", async () => {
  const { createWecomQrAuthorization } = await api();
  for (const auth_url of [
    "https://evil.invalid/secret",
    "https://user:secret@work.weixin.qq.com/ai/qc/auth",
  ]) {
    await expect(
      createWecomQrAuthorization({
        fetch: async () => response({ scode: "secret", auth_url }),
      }),
    ).rejects.toThrow("wecom_qr_invalid_response");
  }
  await expect(
    createWecomQrAuthorization({
      fetch: async () => new Response("s".repeat(65537)),
    }),
  ).rejects.toThrow("wecom_qr_response_too_large");
});

it("bounds hung requests at 10s even when fetch ignores abort", async () => {
  const { createWecomQrAuthorization } = await api();
  vi.useFakeTimers();
  const pending = createWecomQrAuthorization({ fetch: () => new Promise(() => {}) });
  const check = expect(pending).rejects.toThrow("wecom_qr_request_timeout");
  await vi.advanceTimersByTimeAsync(10000);
  await check;
});

it("expires polling after 5m and ignores late results after cancellation", async () => {
  const { createWecomQrAuthorization } = await api();
  vi.useFakeTimers();
  const qr = await createWecomQrAuthorization({
    fetch: async (url) =>
      response(
        String(url).includes("generate")
          ? { scode: "poll", auth_url: "https://work.weixin.qq.com/ai/qc/auth" }
          : { status: "waiting" },
      ),
  });
  const pending = qr.waitForCredentials();
  const check = expect(pending).rejects.toThrow("wecom_qr_expired");
  await vi.advanceTimersByTimeAsync(300000);
  await check;
  const other = await createWecomQrAuthorization({
    fetch: async () =>
      response({ scode: "poll", auth_url: "https://work.weixin.qq.com/ai/qc/auth" }),
  });
  other.cancel();
  await expect(other.waitForCredentials()).rejects.toThrow("wecom_qr_cancelled");
});
