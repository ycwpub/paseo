import { randomUUID } from "node:crypto";
import type { LarkUserLogin } from "@getpaseo/protocol/channel/lark/user-identity";
import { importCookieString, QrLoginSession } from "./protocol/auth.js";
import { LarkUserStore } from "./store.js";
import { LarkUserError, safePersonalError } from "./errors.js";
import type { LarkRegionName } from "./types.js";

type Qr = Pick<QrLoginSession, "qrContent" | "startedAt" | "cancel" | "poll" | "finish">;
interface Attempt {
  snapshot: LarkUserLogin;
  qr?: Qr;
  polling?: Promise<LarkUserLogin>;
}
const progressMessages = {
  scanned: "已扫码，请在手机上确认",
  expired: "二维码已过期，请重新生成",
  failed: "扫码登录失败，请重新生成",
  waiting: "等待扫码",
};
const isCancelled = (attempt: Attempt) => attempt.snapshot.state === "cancelled";
export class LarkUserAccounts {
  private readonly attempts = new Map<string, Attempt>();
  constructor(
    private readonly store: LarkUserStore,
    private readonly auth: {
      createQr?: (region: LarkRegionName) => Promise<Qr>;
      importCookie?: typeof importCookieString;
    } = {},
  ) {}
  async start(region: LarkRegionName): Promise<LarkUserLogin> {
    for (const [id, attempt] of this.attempts)
      if (
        attempt.snapshot.region === region &&
        !["success", "failed", "expired", "cancelled"].includes(attempt.snapshot.state)
      )
        this.cancel(id);
    // Retain recent cancelled attempts for late poll responses, bound memory.
    if (this.attempts.size >= 50) this.attempts.delete(this.attempts.keys().next().value!);
    const id = randomUUID();
    const attempt: Attempt = {
      snapshot: {
        id,
        region,
        state: "starting",
        expiresAt: Date.now() + 180_000,
        message: "正在生成登录二维码",
      },
    };
    this.attempts.set(id, attempt);
    try {
      const qr = await (this.auth.createQr ?? ((name) => QrLoginSession.create({ region: name })))(
        region,
      );
      if (attempt.snapshot.state === "cancelled") qr.cancel();
      else {
        attempt.qr = qr;
        attempt.snapshot = {
          ...attempt.snapshot,
          state: "waiting",
          qrContent: qr.qrContent,
          message: region === "feishu" ? "请用飞书 App 扫码" : "请用 Lark App 扫码",
        };
      }
    } catch (error) {
      if (attempt.snapshot.state !== "cancelled")
        attempt.snapshot = {
          ...attempt.snapshot,
          state: "failed",
          message: safePersonalError(error),
        };
    }
    return structuredClone(attempt.snapshot);
  }
  cancel(id: string) {
    const attempt = this.attempts.get(id);
    if (!attempt) throw new LarkUserError("个人账号登录尝试不存在，请重新生成二维码。");
    if (attempt.snapshot.state === "success") return structuredClone(attempt.snapshot);
    attempt.qr?.cancel();
    attempt.snapshot = { ...attempt.snapshot, state: "cancelled", message: "登录已取消" };
    delete attempt.snapshot.qrContent;
    return structuredClone(attempt.snapshot);
  }
  stop() {
    for (const [id, a] of this.attempts)
      if (!["success", "cancelled"].includes(a.snapshot.state)) this.cancel(id);
  }
  async poll(id: string): Promise<LarkUserLogin> {
    const attempt = this.attempts.get(id);
    if (!attempt) throw new LarkUserError("个人账号登录尝试不存在，请重新生成二维码。");
    if (["cancelled", "expired", "success", "failed"].includes(attempt.snapshot.state))
      return structuredClone(attempt.snapshot);
    if (attempt.snapshot.expiresAt <= Date.now()) {
      attempt.qr?.cancel();
      attempt.snapshot = {
        ...attempt.snapshot,
        state: "expired",
        message: "二维码已过期，请重新生成",
      };
      delete attempt.snapshot.qrContent;
      return structuredClone(attempt.snapshot);
    }
    if (!attempt.qr) return structuredClone(attempt.snapshot);
    if (attempt.polling) return attempt.polling;
    const qr = attempt.qr;
    attempt.polling = (async () => {
      try {
        const progress = await qr.poll();
        if (isCancelled(attempt)) return structuredClone(attempt.snapshot);
        if (progress.state === "success") {
          const result = await qr.finish();
          if (isCancelled(attempt)) return structuredClone(attempt.snapshot);
          const account = await this.store.connect(result);
          if (isCancelled(attempt)) {
            await this.store.disconnect(account.id);
            return structuredClone(attempt.snapshot);
          }
          attempt.snapshot = {
            ...attempt.snapshot,
            state: "success",
            accountId: account.id,
            message: `已登录：${account.name}`,
          };
          delete attempt.snapshot.qrContent;
        } else {
          const state =
            progress.state === "scanned" ||
            progress.state === "expired" ||
            progress.state === "failed"
              ? progress.state
              : "waiting";
          attempt.snapshot = { ...attempt.snapshot, state, message: progressMessages[state] };
        }
      } catch (error) {
        if (attempt.snapshot.state !== "cancelled")
          attempt.snapshot = {
            ...attempt.snapshot,
            state: "failed",
            message: safePersonalError(error),
          };
      } finally {
        attempt.polling = undefined;
      }
      return structuredClone(attempt.snapshot);
    })();
    return attempt.polling;
  }
  async import(region: LarkRegionName, cookie: string) {
    try {
      return await this.store.connect(
        await (this.auth.importCookie ?? importCookieString)({ region, cookie }),
      );
    } catch (error) {
      throw new LarkUserError(safePersonalError(error));
    }
  }
}
