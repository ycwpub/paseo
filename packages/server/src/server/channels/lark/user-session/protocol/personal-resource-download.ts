import { finished, Readable } from "node:stream";
import { callbackify } from "node:util";
import type { CookieJar } from "./auth.js";
import type { LarkIncomingMessage } from "./proto.js";
import type { LarkRegion } from "./region.js";
import { personalCommandHuman, personalCommandResources } from "../../lark-user-command-source.js";

export interface PersonalResourceRequest {
  messageId: string;
  key: string;
  type: "image" | "file";
  signal?: AbortSignal;
}
interface DownloadPorts {
  messagesByIds(ids: string[], signal: AbortSignal): Promise<LarkIncomingMessage[]>;
  fetcher: typeof fetch;
  jar: CookieJar;
  region: LarkRegion;
  userId: string;
  userAgent: string;
  lifetime: AbortSignal;
}
function imageUrl(region: LarkRegion, input: PersonalResourceRequest): string {
  // Lark 147 messenger.asar, udBizAll-1/7716bb859f.js, module 279671 Web branch.
  const key = input.key.slice(input.key.indexOf(":") + 1);
  if (!/^[A-Za-z0-9_-][A-Za-z0-9_.:-]*$/u.test(key) || !/^\d+$/u.test(input.messageId))
    throw new Error("个人图片标识无效，无法安全构造下载地址");
  return `${region.fileHost}/api/image/keys/${key}?message_id=${input.messageId}`;
}
function trustedUrl(value: string, region: LarkRegion) {
  if (/[\p{Cc}\\]/u.test(value)) throw new Error("个人附件下载地址无效");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("个人附件下载地址无效");
  }
  const internal = url.origin === region.fileHost || url.origin === region.apiHost;
  const cdn =
    region.name === "feishu"
      ? /^s\d+-imfile\.feishucdn\.com$/u.test(url.hostname)
      : /^s\d+-imfile\.larkcdn\.com$/u.test(url.hostname);
  if (url.protocol !== "https:" || url.username || url.password || url.port || (!internal && !cdn))
    throw new Error("个人附件下载地址不属于该账号区域");
  return { url, internal };
}
export async function downloadPersonalResource(
  input: PersonalResourceRequest,
  ports: DownloadPorts,
): Promise<Readable> {
  const signals = [ports.lifetime, AbortSignal.timeout(15_000)];
  if (input.signal) signals.push(input.signal);
  const signal = AbortSignal.any(signals);
  try {
    return await openResource(input, ports, signal);
  } catch (error) {
    assertDownloadActive(signal);
    throw error;
  }
}
function assertDownloadActive(signal: AbortSignal): void {
  if (signal.aborted) throw downloadCancellation(signal);
}
function downloadCancellation(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error && reason.message.startsWith("个人账号连接已停止")) return reason;
  return new Error(
    reason instanceof Error && reason.name === "TimeoutError"
      ? "个人附件下载超时"
      : "个人附件下载已取消",
  );
}
async function openResource(
  input: PersonalResourceRequest,
  ports: DownloadPorts,
  signal: AbortSignal,
): Promise<Readable> {
  assertDownloadActive(signal);
  const source = (await ports.messagesByIds([input.messageId], signal)).find(
    (message) => message.messageId === input.messageId,
  );
  assertDownloadActive(signal);
  if (
    !source ||
    source.fromId !== ports.userId ||
    !source.fromId ||
    !personalCommandHuman(source.raw) ||
    source.raw.status === 2
  )
    throw new Error("个人附件源消息不是本人发送或已失效");
  const resource = personalCommandResources(source).find(
    (candidate) => candidate.key === input.key && candidate.type === input.type,
  );
  if (!resource) throw new Error("个人附件标识与源消息不匹配");
  if (!resource.url && input.type === "file")
    throw new Error("个人文件仅有资源标识，尚无已验证的下载协议；需要源消息提供可信下载地址");
  const { url, internal } = trustedUrl(resource.url ?? imageUrl(ports.region, input), ports.region);
  const response = await ports
    .fetcher(url.href, {
      redirect: "manual",
      headers: {
        origin: ports.region.webOrigin,
        referer: `${ports.region.webOrigin}/`,
        "user-agent": ports.userAgent,
        ...(internal ? { cookie: ports.jar.header() } : {}),
      },
      signal,
    })
    .catch(() => {
      assertDownloadActive(signal);
      throw new Error("个人附件下载请求失败，请检查个人账号连接");
    });
  if (signal.aborted) {
    await response.body?.cancel();
    assertDownloadActive(signal);
  }
  if (internal) ports.jar.absorb(response.headers);
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`个人附件下载失败（HTTP ${response.status}）`);
  }
  return resourceStream(response.body, signal);
}

function resourceStream(body: ReadableStream<Uint8Array>, signal: AbortSignal): Readable {
  const reader = body.getReader();
  const closeReader = callbackify(async () => {
    try {
      await reader.cancel();
    } finally {
      reader.releaseLock();
    }
  });
  let reading = false;
  const stream = new Readable({
    read() {
      if (reading) return;
      reading = true;
      void (async () => {
        assertDownloadActive(signal);
        const { done, value } = await reader.read();
        assertDownloadActive(signal);
        reading = false;
        if (!stream.destroyed) stream.push(done ? null : value);
      })().catch((error: unknown) =>
        stream.destroy(error instanceof Error ? error : new Error("个人附件读取失败")),
      );
    },
    destroy(error, callback) {
      signal.removeEventListener("abort", cancel);
      closeReader(() => callback(error));
    },
  });
  function cancel() {
    stream.destroy(downloadCancellation(signal));
  }
  // Abort may arrive before the caller attaches a consumer or an error listener.
  finished(stream, () => signal.removeEventListener("abort", cancel));
  signal.addEventListener("abort", cancel, { once: true });
  return stream;
}
