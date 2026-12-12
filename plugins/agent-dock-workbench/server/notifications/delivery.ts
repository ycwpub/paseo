import { createHash, createHmac } from "node:crypto";
import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import type {
  DeliveryStatus,
  NotificationConfig,
  NotificationEvent,
  WebhookConfig,
} from "../../shared/notifications.js";

export function commandFingerprint(command: NotificationConfig["command"]): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        host: hostname(),
        executable: command.executable,
        args: command.args,
      }),
    )
    .digest("hex");
}
export function commandConfirmationPath(
  directory: string,
  command: NotificationConfig["command"],
): string {
  return path.join(directory, `command-${commandFingerprint(command)}.confirmed.json`);
}
export async function checkCommandTrust(
  directory: string,
  command: NotificationConfig["command"],
): Promise<void> {
  if (process.platform === "win32") throw new Error("此平台不支持可信本地命令通知");
  if (!path.isAbsolute(command.executable)) throw new Error("本地命令必须使用绝对路径");
  try {
    const file = commandConfirmationPath(directory, command);
    const info = await stat(file);
    if (info.uid !== process.getuid!() || (info.mode & 0o077) !== 0)
      throw new Error("unsafe confirmation");
    const value: unknown = JSON.parse(await readFile(file, "utf8"));
    if (
      !value ||
      typeof value !== "object" ||
      !("fingerprint" in value) ||
      value.fingerprint !== commandFingerprint(command) ||
      !("host" in value) ||
      value.host !== hostname()
    )
      throw new Error("invalid confirmation");
  } catch {
    throw new Error("必须先在 daemon 主机写入仅本人可读的命令指纹确认文件；客户端不能代替主机授权");
  }
}
function notificationTitle(event: NotificationEvent): string {
  const labels = {
    completed: "已完成",
    failed: "执行失败",
    waiting_approval: "等待授权",
    notify: "主动提醒",
    canceled: "已停止",
  };
  return `${event.title || "Paseo 任务"} · ${
    event.batchCount > 1 ? `${event.batchCount} 项` : ""
  }${event.ask ? "需要你拍板" : labels[event.kind]}`;
}
function webhookPayload(
  hook: WebhookConfig,
  event: NotificationEvent,
  title: string,
  text: string,
  headers: Record<string, string>,
): unknown {
  let value: unknown;
  switch (hook.preset) {
    case "lark":
      value = {
        msg_type: "interactive",
        card: {
          config: { wide_screen_mode: true },
          header: { title: { tag: "plain_text", content: title } },
          elements: [{ tag: "markdown", content: text }],
        },
      };
      break;
    case "dingtalk":
      value = {
        msgtype: "markdown",
        markdown: { title, text: `### ${title}\n\n${text}` },
        at: { isAtAll: false },
      };
      break;
    case "wecom":
      value = {
        msgtype: "markdown",
        markdown: { content: `**${title}**\n${text}` },
      };
      break;
    case "bark":
      value = {
        title,
        body: text,
        group: "Paseo",
        level: event.urgent || event.ask ? "timeSensitive" : "active",
      };
      break;
    case "slack":
      value = { text: `${title}\n${text}`, link_names: false };
      break;
    case "discord":
      value = {
        embeds: [
          {
            title: title.slice(0, 250),
            description: text,
            timestamp: new Date(event.at).toISOString(),
          },
        ],
        allowed_mentions: { parse: [] },
      };
      break;
    case "ntfy":
      headers["Content-Type"] = "text/plain; charset=utf-8";
      headers.Title = /^[\x20-\x7e]*$/.test(title)
        ? title
        : `=?UTF-8?B?${Buffer.from(title).toString("base64")}?=`;
      headers.Priority = event.urgent || event.ask || event.kind === "failed" ? "high" : "default";
      break;
    default:
      value = { ...event, title, status: event.kind, summary: text };
  }
  return value;
}
export function buildWebhookRequest(hook: WebhookConfig, event: NotificationEvent) {
  const title = notificationTitle(event);
  const text = event.text.slice(0, 3500);
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    ...hook.headers,
  };
  let value = webhookPayload(hook, event, title, text, headers);
  let url = hook.url;
  if (hook.secret && hook.preset === "lark") {
    const timestamp = String(Math.floor(Date.now() / 1000));
    value = {
      ...Object(value),
      timestamp,
      sign: createHmac("sha256", `${timestamp}\n${hook.secret}`).update("").digest("base64"),
    };
  }
  if (hook.secret && hook.preset === "dingtalk") {
    const timestamp = String(Date.now());
    const target = new URL(url);
    target.searchParams.set("timestamp", timestamp);
    target.searchParams.set(
      "sign",
      createHmac("sha256", hook.secret).update(`${timestamp}\n${hook.secret}`).digest("base64"),
    );
    url = target.toString();
  }
  const body = hook.preset === "ntfy" ? text : JSON.stringify(value);
  if (hook.secret)
    headers["x-paseo-signature"] = `sha256=${createHmac("sha256", hook.secret)
      .update(body)
      .digest("hex")}`;
  return { url, headers, body };
}
async function limitedBody(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  let body = "";
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return body;
      bytes += chunk.value.byteLength;
      if (bytes > 65536) throw new Error("response too large");
      body += new TextDecoder().decode(chunk.value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
function accepted(preset: WebhookConfig["preset"], body: string): boolean {
  if (preset === "generic") return true;
  if (preset === "slack") return body.trim() === "ok";
  if (preset === "discord" && !body.trim()) return true;
  try {
    const json: unknown = JSON.parse(body);
    if (!json || typeof json !== "object") return false;
    if (preset === "lark")
      return ("code" in json && json.code === 0) || ("StatusCode" in json && json.StatusCode === 0);
    if (preset === "dingtalk" || preset === "wecom") return "errcode" in json && json.errcode === 0;
    if (preset === "bark") return "code" in json && json.code === 200;
    if (preset === "ntfy") return "id" in json && !("error" in json);
    return !("code" in json);
  } catch {
    return false;
  }
}
export async function deliverWebhook(
  hook: WebhookConfig,
  event: NotificationEvent,
  signal?: AbortSignal,
): Promise<DeliveryStatus> {
  const started = Date.now();
  let result: DeliveryStatus = {
    channel: hook.id,
    eventId: event.id,
    ok: false,
    at: started,
    attempts: 0,
    durationMs: 0,
    error: "尚未投递",
  };
  for (let attempt = 0; attempt <= hook.retries; attempt++) {
    if (signal?.aborted) return { ...result, error: "插件已停止" };
    const abort = new AbortController();
    const cancel = () => abort.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(cancel, hook.timeoutMs);
    let retry = false;
    try {
      const request = buildWebhookRequest(hook, event);
      const response = await fetch(request.url, {
        method: "POST",
        headers: request.headers,
        body: request.body,
        signal: abort.signal,
        redirect: "error",
      });
      const body = await limitedBody(response);
      const ok = response.ok && accepted(hook.preset, body);
      result = {
        channel: hook.id,
        eventId: event.id,
        ok,
        at: Date.now(),
        attempts: attempt + 1,
        durationMs: Date.now() - started,
        statusCode: response.status,
        detail: `HTTP ${response.status}`,
        ...(!ok
          ? {
              error: response.ok ? "平台拒绝通知（响应业务状态失败）" : `HTTP ${response.status}`,
            }
          : {}),
      };
      retry = response.status === 429 || response.status >= 500;
    } catch {
      result = {
        channel: hook.id,
        eventId: event.id,
        ok: false,
        at: Date.now(),
        attempts: attempt + 1,
        durationMs: Date.now() - started,
        error: abort.signal.aborted ? "请求超时" : "网络请求失败（详情已隐藏以保护凭据）",
      };
      retry = true;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    }
    if (result.ok || !retry) return result;
  }
  return result;
}
export async function deliverCommand(
  directory: string,
  command: NotificationConfig["command"],
  event: NotificationEvent,
  signal: AbortSignal,
): Promise<DeliveryStatus> {
  const started = Date.now();
  const status = (ok: boolean, error?: string): DeliveryStatus => ({
    channel: "command",
    eventId: event.id,
    ok,
    at: Date.now(),
    attempts: 1,
    durationMs: Date.now() - started,
    ...(error ? { error } : {}),
  });
  try {
    await checkCommandTrust(directory, command);
  } catch {
    return status(false, "本地主机未确认此命令");
  }
  if (signal.aborted) return status(false, "插件已停止");
  const child = spawn(command.executable, command.args, {
    shell: false,
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
  });
  let expired = false;
  let spawnFailed = false;
  const kill = () => {
    expired = true;
    if (child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }
  };
  signal.addEventListener("abort", kill, { once: true });
  const timer = setTimeout(kill, command.timeoutMs);
  child.once("error", () => {
    spawnFailed = true;
  });
  child.stdin.on("error", () => {});
  child.stdin.end(JSON.stringify(event));
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
  clearTimeout(timer);
  signal.removeEventListener("abort", kill);
  let error: string | undefined;
  if (spawnFailed) error = "本地命令启动失败";
  else if (expired) error = "本地命令已超时或取消";
  else if (code !== 0) error = `本地命令退出码 ${code}`;
  return status(code === 0 && !expired && !spawnFailed, error);
}
