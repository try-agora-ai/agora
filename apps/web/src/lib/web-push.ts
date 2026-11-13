import { type ApiClient, fetchPushSettings, removePushSubscription, savePushSubscription } from "@/lib/api.ts";

/**
 * ADR-0124: where this browser stands on notifications. `unsupported`: no service worker or Push API (an insecure
 * origin, an old browser); `unavailable`: the server has no keys; `denied`: the person blocked them in the browser;
 * `off` and `on`: whether this browser is subscribed.
 */
export type PushState = "unsupported" | "unavailable" | "denied" | "off" | "on";

const WORKER = "/sw.js";

function pushSupported(): boolean {
  return (
    typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window
  );
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration(WORKER);
  return (await registration?.pushManager.getSubscription()) ?? null;
}

export async function readPushState(client: ApiClient): Promise<PushState> {
  if (!pushSupported()) return "unsupported";
  const settings = await fetchPushSettings(client);
  if (!settings.ok || !settings.value.available) return "unavailable";
  if (Notification.permission === "denied") return "denied";
  return (await currentSubscription()) ? "on" : "off";
}

/** The VAPID key as the Push API takes it. */
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(base64url.length / 4) * 4, "=");
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Asks the browser's permission, subscribes it and gives the API the subscription. Answers the state after. */
export async function turnPushOn(client: ApiClient): Promise<PushState> {
  if (!pushSupported()) return "unsupported";
  const settings = await fetchPushSettings(client);
  if (!settings.ok || !settings.value.available) return "unavailable";
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission === "denied" ? "denied" : "off";
  const registration = await navigator.serviceWorker.register(WORKER);
  await navigator.serviceWorker.ready;
  const subscription =
    (await registration.pushManager.getSubscription()) ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes(settings.value.publicKey),
    }));
  const json = subscription.toJSON();
  const keys = json.keys;
  if (!json.endpoint || !keys?.p256dh || !keys.auth) return "off";
  const saved = await savePushSubscription(client, {
    endpoint: json.endpoint,
    keys: { p256dh: keys.p256dh, auth: keys.auth },
  });
  return saved ? "on" : "off";
}

/** Unsubscribes this browser here and at the API. */
export async function turnPushOff(client: ApiClient): Promise<PushState> {
  if (!pushSupported()) return "unsupported";
  const subscription = await currentSubscription();
  if (subscription) {
    await removePushSubscription(client, subscription.endpoint);
    await subscription.unsubscribe();
  }
  return "off";
}
