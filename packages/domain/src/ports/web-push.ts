// ADR-0124: browser notifications (Web Push). The implementation is in `adapters/web-push/`; no type of the library
// appears here.

/** Where the browser's push service delivers to one subscription, with the keys that encrypt the payload. */
export type PushSubscriptionTarget = { endpoint: string; p256dh: string; auth: string };

/**
 * What a notification says. Generic by rule (ADR-0124): who, what kind and which Room, never a message's content.
 * `url` is a path of the web; `tag` replaces an earlier notification of the same thing on the device.
 */
export type PushMessage = { title: string; body: string; url: string; tag: string };

export type WebPush = {
  /** The VAPID public key the browser subscribes with. */
  publicKey: string;
  /**
   * `sent` once the push service accepted it; `gone` when the service says the subscription no longer exists (404 or
   * 410), so it is forgotten. Rejects on any other refusal.
   */
  send(target: PushSubscriptionTarget, message: PushMessage): Promise<"sent" | "gone">;
};
