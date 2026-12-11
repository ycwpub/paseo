// Protocol reference: botmux (MIT), attribution in docs/third-party/botmux-license.md.
import { wecomAbortable, wecomDelay, wecomRecord, wecomToken } from "./wecom-async.js";

const ORIGIN = "https://work.weixin.qq.com";
const fail = (code: string) => new Error(`wecom_qr_${code}`);
export interface WecomQrCredentials {
  botId: string;
  secret: string;
}
export interface WecomQrAuthorization {
  authUrl: string;
  expiresAt: number;
  waitForCredentials(): Promise<WecomQrCredentials>;
  cancel(): void;
}
export interface WecomQrOptions {
  signal?: AbortSignal;
  fetch?: typeof fetch;
  now?: () => number;
}

export async function createWecomQrAuthorization(
  options: WecomQrOptions = {},
): Promise<WecomQrAuthorization> {
  const controller = new AbortController();
  let reason = "cancelled";
  const cancel = () => controller.abort();
  options.signal?.addEventListener("abort", cancel, { once: true });
  if (options.signal?.aborted) cancel();
  const dispose = () => options.signal?.removeEventListener("abort", cancel);
  const now = options.now ?? Date.now;
  const expiresAt = now() + 300000;
  async function request(url: URL): Promise<Record<string, unknown>> {
    const timeout = new AbortController();
    const abort = () => timeout.abort();
    controller.signal.addEventListener("abort", abort, { once: true });
    if (controller.signal.aborted) abort();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      timeout.abort();
    }, 10000);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      return await wecomAbortable(
        (async () => {
          const response = await (options.fetch ?? fetch)(url, {
            signal: timeout.signal,
            redirect: "error",
            credentials: "omit",
          });
          if (timeout.signal.aborted) {
            void response.body?.cancel().catch(() => {});
            throw fail("cancelled");
          }
          if (!response.ok || !response.body) throw fail("request_failed");
          const size = response.headers.get("content-length");
          if (size && (!/^\d+$/.test(size) || Number(size) > 65536))
            throw fail("response_too_large");
          reader = response.body.getReader();
          const chunks: Uint8Array[] = [];
          let length = 0;
          while (true) {
            const next = await wecomAbortable(reader.read(), timeout.signal);
            if (next.done) break;
            length += next.value.byteLength;
            if (length > 65536) throw fail("response_too_large");
            chunks.push(next.value);
          }
          const data = wecomRecord(
            JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))),
          );
          if (data.errcode !== undefined && data.errcode !== 0) throw fail("invalid_response");
          return data;
        })(),
        timeout.signal,
      );
    } catch (error) {
      if (controller.signal.aborted) throw fail(reason);
      if (timedOut) throw fail("request_timeout");
      if (error instanceof Error && /^wecom_qr_[a-z_]+$/.test(error.message)) throw error;
      throw fail("request_failed");
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener("abort", abort);
      void reader?.cancel().catch(() => {});
    }
  }
  try {
    const generate = new URL("/ai/qc/generate", ORIGIN);
    generate.searchParams.set("source", "wecom_cli_external");
    const platformCodes: Partial<Record<NodeJS.Platform, string>> = {
      darwin: "1",
      win32: "2",
      linux: "3",
    };
    generate.searchParams.set("plat", platformCodes[process.platform] ?? "0");
    const data = wecomRecord((await request(generate)).data);
    if (controller.signal.aborted) throw fail(reason);
    if (!wecomToken(data.scode) || !wecomToken(data.auth_url, 8192)) throw fail("invalid_response");
    let auth: URL;
    try {
      auth = new URL(data.auth_url);
    } catch {
      throw fail("invalid_response");
    }
    if (
      auth.origin !== ORIGIN ||
      auth.username ||
      auth.password ||
      !auth.pathname.startsWith("/ai/") ||
      auth.hash
    )
      throw fail("invalid_response");
    let scode = data.scode;
    let waiting = false;
    return {
      authUrl: auth.href,
      expiresAt,
      cancel() {
        cancel();
        dispose();
        scode = "";
      },
      async waitForCredentials() {
        if (waiting) throw fail("already_waiting");
        waiting = true;
        const timer = setTimeout(
          () => {
            reason = "expired";
            cancel();
          },
          Math.max(0, expiresAt - now()),
        );
        try {
          while (true) {
            if (controller.signal.aborted) throw fail(reason);
            if (now() >= expiresAt) throw fail("expired");
            const query = new URL("/ai/qc/query_result", ORIGIN);
            query.searchParams.set("scode", scode);
            const result = wecomRecord((await request(query)).data);
            if (controller.signal.aborted) throw fail(reason);
            if (now() >= expiresAt) throw fail("expired");
            if (!wecomToken(result.status, 128)) throw fail("invalid_response");
            if (result.status === "success") {
              const bot = wecomRecord(result.bot_info);
              if (!wecomToken(bot.botid) || !wecomToken(bot.secret)) throw fail("invalid_response");
              return { botId: bot.botid, secret: bot.secret };
            }
            if (["expired", "cancelled", "failed"].includes(result.status)) throw fail("expired");
            await wecomDelay(3000, controller.signal);
          }
        } catch (error) {
          if (controller.signal.aborted) throw fail(reason);
          throw error;
        } finally {
          clearTimeout(timer);
          dispose();
          scode = "";
        }
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
