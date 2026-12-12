const PREFIX = "paseo:browser-notification-claim:";
const TTL = 5 * 60_000;

export class BrowserNotificationClaims {
  private readonly seen = new Set<string>();
  private readonly pending = new Set<string>();
  private readonly token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  private channel: BroadcastChannel | undefined;
  private readonly candidates = new Map<string, Set<string>>();
  private lastCleanup = -Infinity;

  constructor(private readonly target?: Window) {}

  private openChannel() {
    if (this.channel || !this.target || typeof BroadcastChannel === "undefined") return;
    try {
      this.channel = new BroadcastChannel("paseo:browser-notification-claims");
      this.channel.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
        if (!data || typeof data !== "object") return;
        const message = data as {
          id?: unknown;
          token?: unknown;
          claimed?: unknown;
        };
        if (typeof message.id !== "string") return;
        if (message.claimed === true) this.remember(message.id);
        else if (typeof message.token === "string") {
          const candidates = this.candidates.get(message.id);
          const fresh = !candidates?.has(message.token);
          candidates?.add(message.token);
          if (fresh && this.pending.has(message.id)) {
            this.channel?.postMessage({ id: message.id, token: this.token });
          }
        }
      });
    } catch {
      /* Storage election remains available without BroadcastChannel. */
    }
  }

  private remember(id: string) {
    this.seen.add(id);
    if (this.seen.size > 500) this.seen.delete(this.seen.values().next().value!);
  }

  private claimed(id: string) {
    if (this.seen.has(id)) return true;
    try {
      return Number(this.target?.localStorage.getItem(`${PREFIX}${id}`)) > Date.now();
    } catch {
      return false;
    }
  }

  private finish(id: string) {
    if (this.claimed(id)) return false;
    this.remember(id);
    try {
      this.target?.localStorage.setItem(`${PREFIX}${id}`, String(Date.now() + TTL));
    } catch {
      /* Keep the in-memory/channel claim in private mode. */
    }
    this.channel?.postMessage({ id, claimed: true });
    return true;
  }

  private hasWritableStorage() {
    try {
      const storage = this.target?.localStorage;
      if (!storage) return false;
      const key = `${PREFIX}probe:${this.token}`;
      storage.setItem(key, String(Date.now() + TTL));
      storage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  }

  async claim(id: string): Promise<boolean> {
    this.pruneExpiredClaims();
    this.openChannel();
    if (this.claimed(id) || this.pending.has(id)) return false;
    this.pending.add(id);
    try {
      const locks = this.target?.navigator.locks;
      if (locks && this.hasWritableStorage()) {
        // The check and write must share a lock: localStorage get/set alone is not atomic.
        return await locks.request(`${PREFIX}${id}`, () => this.finish(id));
      }
      if (!this.target) return this.finish(id);
      const contenders = new Set([this.token]);
      this.candidates.set(id, contenders);
      const candidatePrefix = `${PREFIX}candidate:${id}:`;
      const candidateKey = `${candidatePrefix}${this.token}`;
      try {
        this.target.localStorage.setItem(candidateKey, String(Date.now() + TTL));
      } catch {
        /* Elect over the channel when storage is blocked. */
      }
      this.channel?.postMessage({ id, token: this.token });
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
      try {
        const storage = this.target.localStorage;
        for (let i = 0; i < storage.length; i++) {
          const key = storage.key(i);
          if (key?.startsWith(candidatePrefix) && Number(storage.getItem(key)) > Date.now())
            contenders.add(key.slice(candidatePrefix.length));
        }
      } catch {
        /* Channel candidates still participate. */
      }
      if ([...contenders].sort()[0] !== this.token || this.claimed(id)) return false;
      return this.finish(id);
    } finally {
      this.pending.delete(id);
      this.candidates.delete(id);
    }
  }

  private pruneExpiredClaims() {
    const now = Date.now();
    if (now - this.lastCleanup < 60_000) return;
    this.lastCleanup = now;
    try {
      const storage = this.target?.localStorage;
      if (!storage) return;
      for (let i = storage.length - 1; i >= 0; i--) {
        const key = storage.key(i);
        if (!key?.startsWith(PREFIX)) continue;
        const expires = Number(storage.getItem(key));
        if (!Number.isFinite(expires) || expires <= now) storage.removeItem(key);
      }
    } catch {
      /* Cleanup is best-effort in restricted storage environments. */
    }
  }

  stop() {
    this.channel?.close();
    this.channel = undefined;
    this.lastCleanup = -Infinity;
    this.pruneExpiredClaims();
  }
}
