import { Asset } from "expo-asset";
import { getDesktopHost } from "@/desktop/host";
import { parseNotificationOpenTarget, WEB_NOTIFICATION_CLICK_EVENT } from "@/notification-open";
import { isNative } from "@/constants/platform";
import {
  getBrowserNotificationCenter,
  type BrowserNotificationEvent,
} from "@/notifications/browser-center";
import { playBrowserNotificationSound } from "@/notifications/browser-sound";

interface OsNotificationPayload {
  title: string;
  body?: string;
  data?: Record<string, unknown>;
  browserNotification?: BrowserNotificationEvent;
}

export interface WebNotificationClickDetail {
  data?: Record<string, unknown>;
}

interface WebNotificationInstance {
  addEventListener: (type: "click", listener: (event: Event) => void) => void;
  close?: () => void;
}

let permissionRequest: Promise<boolean> | null = null;
let notificationIconUrl: string | null | undefined;

function getDesktopNotificationSender():
  | ((payload: {
      title: string;
      body?: string;
      data?: Record<string, unknown>;
    }) => Promise<boolean>)
  | null {
  const sendNotification = getDesktopHost()?.notification?.sendNotification;
  return typeof sendNotification === "function"
    ? (sendNotification as (payload: {
        title: string;
        body?: string;
        data?: Record<string, unknown>;
      }) => Promise<boolean>)
    : null;
}

function getWebNotificationConstructor(): {
  permission: string;
  requestPermission?: () => Promise<string>;
  new (
    title: string,
    options?: {
      body?: string;
      data?: Record<string, unknown>;
      icon?: string;
      silent?: boolean;
      tag?: string;
    },
  ): unknown;
} | null {
  const NotificationConstructor = (
    globalThis as {
      Notification?: {
        permission: string;
        requestPermission?: () => Promise<string>;
        new (
          title: string,
          options?: {
            body?: string;
            data?: Record<string, unknown>;
            icon?: string;
            silent?: boolean;
            tag?: string;
          },
        ): unknown;
      };
    }
  ).Notification;
  return NotificationConstructor ?? null;
}

async function ensureNotificationPermission(): Promise<boolean> {
  const NotificationConstructor = getWebNotificationConstructor();
  if (!NotificationConstructor) {
    return false;
  }
  if (NotificationConstructor.permission === "granted") {
    return true;
  }
  if (NotificationConstructor.permission === "denied") {
    return false;
  }
  if (permissionRequest) {
    return permissionRequest;
  }
  permissionRequest = Promise.resolve()
    .then(() =>
      NotificationConstructor.requestPermission
        ? NotificationConstructor.requestPermission()
        : "denied",
    )
    .then((permission) => permission === "granted")
    .catch(() => false);
  try {
    return await permissionRequest;
  } finally {
    permissionRequest = null;
  }
}

export async function ensureOsNotificationPermission(): Promise<boolean> {
  if (isNative) {
    return false;
  }
  return await ensureNotificationPermission();
}

function hasNotificationClickTarget(data: Record<string, unknown> | undefined): boolean {
  return parseNotificationOpenTarget(data) !== null;
}

function getWebNotificationIconUrl(): string | undefined {
  if (notificationIconUrl !== undefined) {
    return notificationIconUrl ?? undefined;
  }

  try {
    const asset = Asset.fromModule(require("../../assets/images/notification-icon.png"));
    notificationIconUrl = asset.uri ?? null;
  } catch {
    notificationIconUrl = null;
  }

  return notificationIconUrl ?? undefined;
}

function dispatchWebNotificationClick(detail: WebNotificationClickDetail): boolean {
  const dispatch = (globalThis as { dispatchEvent?: (event: Event) => boolean }).dispatchEvent;
  const CustomEventConstructor = (globalThis as { CustomEvent?: typeof CustomEvent }).CustomEvent;

  if (typeof dispatch !== "function" || !CustomEventConstructor) {
    return false;
  }

  const event = new CustomEventConstructor<WebNotificationClickDetail>(
    WEB_NOTIFICATION_CLICK_EVENT,
    {
      detail,
      cancelable: true,
    },
  );
  return !dispatch.call(globalThis, event);
}

function attachWebClickHandler(
  notification: WebNotificationInstance,
  data: Record<string, unknown> | undefined,
  sessionKey?: string,
): void {
  notification.addEventListener("click", () => {
    if (sessionKey) getBrowserNotificationCenter().clearSession(sessionKey);
    notification.close?.();
    globalThis.focus?.();
    if (hasNotificationClickTarget(data)) {
      dispatchWebNotificationClick({ data });
    }
  });
}

export function recordBrowserNotification(event: BrowserNotificationEvent): void {
  if (isNative || getDesktopNotificationSender()) return;
  getBrowserNotificationCenter().record(event);
}

function browserEvent(payload: OsNotificationPayload): BrowserNotificationEvent {
  if (payload.browserNotification) return payload.browserNotification;
  const identity = JSON.stringify([payload.title, payload.body, payload.data]);
  let hash = 2166136261;
  for (let i = 0; i < identity.length; i++)
    hash = Math.imul(hash ^ identity.charCodeAt(i), 16777619);
  return { eventId: `local:${hash >>> 0}`, at: Date.now() };
}

export async function sendOsNotification(
  payload: OsNotificationPayload,
  isCurrent: () => boolean = () => true,
): Promise<boolean> {
  if (!isCurrent()) return false;
  // Mobile/native notifications should be remote push only.
  if (isNative) {
    return false;
  }

  const desktopNotificationSender = getDesktopNotificationSender();
  if (desktopNotificationSender) {
    if (!isCurrent()) return false;
    return await desktopNotificationSender({
      title: payload.title,
      body: payload.body,
      data: payload.data,
    });
  }

  const center = getBrowserNotificationCenter();
  const event = browserEvent(payload);
  center.record({ ...event, title: payload.title });
  const initialDecision = center.decision(event);
  if (
    (!initialDecision.popup && !initialDecision.sound) ||
    !(await center.claim(event.eventId)) ||
    !isCurrent()
  )
    return false;
  const decision = center.decision(event);
  const prefs = center.preferences();
  const playedSound = decision.sound
    ? await playBrowserNotificationSound(prefs.soundTheme, event.reason, prefs.soundVolume)
    : false;
  if (!decision.popup || !isCurrent()) return playedSound;
  const NotificationConstructor = getWebNotificationConstructor();
  if (NotificationConstructor) {
    const granted = await ensureNotificationPermission();
    if (granted && isCurrent() && center.decision(event).popup) {
      try {
        const notification = new NotificationConstructor(payload.title, {
          body: payload.body,
          data: payload.data,
          icon: getWebNotificationIconUrl(),
          // Local sound preferences own all audio, including mute and zero volume.
          silent: true,
          tag: event.sessionKey,
        }) as WebNotificationInstance;
        attachWebClickHandler(notification, payload.data, event.sessionKey);
        return true;
      } catch {
        /* Some mobile browsers require Service Worker notifications. */
      }
    }
  }

  return playedSound;
}
