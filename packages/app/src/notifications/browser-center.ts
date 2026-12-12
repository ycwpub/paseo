import { BrowserNotificationClaims } from "./browser-claims";
import {
  DEFAULT_BROWSER_NOTIFICATION_PREFERENCES,
  evaluateBrowserNotification,
  type BrowserNotificationPreferences,
} from "./browser-preferences";

const PREFIX = "paseo:browser-notification-session:";

export interface BrowserNotificationEvent {
  eventId: string;
  sessionKey?: string;
  at: number;
  reason?: "finished" | "error" | "permission";
  title?: string;
}

interface SessionRecord extends BrowserNotificationEvent {
  sessionKey: string;
  unread: boolean;
}

function parseRecord(raw: string | null): SessionRecord | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return null;
    const record = value as SessionRecord;
    return typeof record.sessionKey === "string" &&
      typeof record.eventId === "string" &&
      typeof record.at === "number" &&
      Number.isFinite(record.at) &&
      typeof record.unread === "boolean"
      ? record
      : null;
  } catch {
    return null;
  }
}

export function browserSessionKey(serverId: string, kind: "agent" | "terminal", id: string) {
  return `${encodeURIComponent(serverId)}/${kind}/${encodeURIComponent(id)}`;
}

export class BrowserNotificationCenter {
  private records: Record<string, SessionRecord> = {};
  private snapshot: Readonly<Record<string, SessionRecord>> = {};
  private readonly listeners = new Set<() => void>();
  private readonly alerts = new Map<string, string | undefined>();
  private readonly recorded = new Set<string>();
  private readonly claims: BrowserNotificationClaims;
  private getViewedSessions: () => readonly string[] = () => [];
  private getPreferences: () => BrowserNotificationPreferences = () =>
    DEFAULT_BROWSER_NOTIFICATION_PREFERENCES;
  private cleanup: (() => void) | undefined;
  private baseTitle = "";
  private renderedTitle = "";

  constructor(private readonly target?: Window) {
    this.claims = new BrowserNotificationClaims(target);
    this.hydrate();
  }

  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  preferences() {
    return this.getPreferences();
  }
  focused() {
    return (
      !this.target ||
      (this.target.document.visibilityState === "visible" && this.target.document.hasFocus())
    );
  }
  decision(event: BrowserNotificationEvent) {
    return evaluateBrowserNotification(
      this.preferences(),
      this.focused(),
      Boolean(event.sessionKey && this.getViewedSessions().includes(event.sessionKey)),
    );
  }

  private read(key: string) {
    try {
      return (
        parseRecord(this.target?.localStorage.getItem(`${PREFIX}${key}`) ?? null) ??
        this.records[key]
      );
    } catch {
      return this.records[key];
    }
  }

  private write(record: SessionRecord) {
    this.records[record.sessionKey] = record;
    try {
      this.target?.localStorage.setItem(`${PREFIX}${record.sessionKey}`, JSON.stringify(record));
    } catch {
      /* Preserve unread in memory when browser storage is blocked. */
    }
  }

  private publish() {
    this.snapshot = Object.fromEntries(
      Object.entries(this.records).filter(([, record]) => record.unread),
    );
    this.updateTitle();
    for (const listener of this.listeners) listener();
  }

  private hydrate() {
    try {
      const storage = this.target?.localStorage;
      if (storage)
        for (let i = 0; i < storage.length; i++) {
          const key = storage.key(i);
          if (!key?.startsWith(PREFIX)) continue;
          const record = parseRecord(storage.getItem(key));
          if (record) this.records[record.sessionKey] = record;
        }
    } catch {
      /* Hydration must not break notifications in private mode. */
    }
    this.publish();
  }

  record(event: BrowserNotificationEvent) {
    if (!event.eventId || !Number.isFinite(event.at) || this.recorded.has(event.eventId)) return;
    this.recorded.add(event.eventId);
    if (this.recorded.size > 500) this.recorded.delete(this.recorded.values().next().value!);
    const decision = this.decision(event);
    const previous = event.sessionKey ? this.read(event.sessionKey) : undefined;
    if (
      previous &&
      (previous.at > event.at ||
        (previous.at === event.at && previous.eventId === event.eventId && !previous.unread))
    )
      return;
    if (event.sessionKey && previous?.eventId !== event.eventId) {
      this.write({
        ...event,
        sessionKey: event.sessionKey,
        unread: decision.markUnread,
      });
    }
    if (decision.updateTitle) this.alerts.set(event.sessionKey ?? event.eventId, event.sessionKey);
    this.publish();
  }

  clearSession(sessionKey: string) {
    const previous = this.read(sessionKey);
    if (previous?.unread) this.write({ ...previous, unread: false });
    for (const [key, session] of this.alerts) if (session === sessionKey) this.alerts.delete(key);
    this.publish();
  }

  syncViewed = () => {
    if (this.focused()) this.alerts.clear();
    if (this.focused()) for (const key of this.getViewedSessions()) this.clearSession(key);
    this.publish();
  };

  pruneSessions(prefix: string, activeSessionKeys: ReadonlySet<string>) {
    for (const key of Object.keys(this.records)) {
      if (key.startsWith(prefix) && !activeSessionKeys.has(key)) this.clearSession(key);
    }
  }

  claim(eventId: string) {
    return this.claims.claim(eventId);
  }

  private updateTitle() {
    if (!this.target || !this.cleanup) return;
    const document = this.target.document;
    if (document.title !== this.renderedTitle) this.baseTitle = document.title;
    const count = this.preferences().tabTitleBadge ? this.alerts.size : 0;
    this.renderedTitle = count ? `(${count}) ${this.baseTitle}` : this.baseTitle;
    if (document.title !== this.renderedTitle) document.title = this.renderedTitle;
  }

  start(options: {
    getViewedSessions: () => readonly string[];
    getPreferences?: () => BrowserNotificationPreferences;
  }) {
    this.stop();
    this.getViewedSessions = options.getViewedSessions;
    this.getPreferences =
      options.getPreferences ?? (() => DEFAULT_BROWSER_NOTIFICATION_PREFERENCES);
    if (!this.target) return () => {};
    const target = this.target;
    this.baseTitle = target.document.title;
    this.renderedTitle = this.baseTitle;
    const onStorage = (event: StorageEvent) => {
      if (event.key === null) {
        this.records = {};
        this.alerts.clear();
      } else if (event.key.startsWith(PREFIX)) {
        const record = parseRecord(event.newValue);
        const key = event.key.slice(PREFIX.length);
        if (record) this.records[key] = record;
        else delete this.records[key];
        if (!record?.unread)
          for (const [alertKey, session] of this.alerts)
            if (session === key) this.alerts.delete(alertKey);
      } else return;
      this.syncViewed();
    };
    const observer = new MutationObserver(() => this.updateTitle());
    const onVisibility = () => {
      if (target.document.visibilityState === "visible") this.alerts.clear();
      this.syncViewed();
    };
    observer.observe(target.document.head, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    target.addEventListener("storage", onStorage);
    target.addEventListener("focus", this.syncViewed);
    target.document.addEventListener("visibilitychange", onVisibility);
    this.cleanup = () => {
      observer.disconnect();
      target.removeEventListener("storage", onStorage);
      target.removeEventListener("focus", this.syncViewed);
      target.document.removeEventListener("visibilitychange", onVisibility);
      if (target.document.title === this.renderedTitle) target.document.title = this.baseTitle;
    };
    this.hydrate();
    this.syncViewed();
    return () => this.stop();
  }

  stop() {
    this.cleanup?.();
    this.cleanup = undefined;
    this.claims.stop();
  }
}

let center: BrowserNotificationCenter | undefined;
export function getBrowserNotificationCenter() {
  center ??= new BrowserNotificationCenter(typeof window === "undefined" ? undefined : window);
  return center;
}
