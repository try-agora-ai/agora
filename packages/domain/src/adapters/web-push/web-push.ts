import { createECDH, createHash } from "node:crypto";
import webPush from "web-push";
import type { PushMessage, PushSubscriptionTarget, WebPush } from "../../ports/web-push.ts";

/** The VAPID identity of the server (ADR-0117): its key pair, base64url, and a `mailto:` or `https:` contact. */
export type VapidKeys = { publicKey: string; privateKey: string; subject: string };

// How long the push service keeps a notification for a device that is offline. A day: what waits on the person still
// waits tomorrow, and the inbox has it anyway.
const TTL_SECONDS = 24 * 60 * 60;

/** Web Push through the `web-push` library: VAPID signing and the payload's encryption (RFC 8291, RFC 8292). */
export function createWebPush(keys: VapidKeys): WebPush {
  return {
    publicKey: keys.publicKey,
    async send(target: PushSubscriptionTarget, message: PushMessage) {
      try {
        await webPush.sendNotification(
          { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
          JSON.stringify(message),
          {
            TTL: TTL_SECONDS,
            urgency: "normal",
            topic: topicOf(message.tag),
            vapidDetails: { subject: keys.subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
          },
        );
        return "sent";
      } catch (error) {
        if (error instanceof webPush.WebPushError && (error.statusCode === 404 || error.statusCode === 410)) {
          return "gone";
        }
        // The library's error carries the endpoint and the response body; only the status goes on.
        const status = error instanceof webPush.WebPushError ? error.statusCode : undefined;
        throw new Error(`The push service refused the notification${status === undefined ? "" : ` (${status})`}`);
      }
    },
  };
}

/** RFC 8030: a topic is at most 32 characters of the URL-safe base64 alphabet. */
function topicOf(tag: string): string {
  return createHash("sha256").update(tag).digest("base64url").slice(0, 32);
}

/**
 * ADR-0117: VAPID keys for development only, when none are configured: derived from a fixed seed, so the API and the
 * Run Worker, two processes, sign with the same pair without sharing a file. Never used outside development; the
 * configuration refuses to start production without real keys.
 */
export function developmentVapidKeys(): VapidKeys {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(createHash("sha256").update("agora-development-vapid-key").digest());
  return {
    publicKey: ecdh.getPublicKey().toString("base64url"),
    privateKey: ecdh.getPrivateKey().toString("base64url"),
    subject: "mailto:dev@agora.localhost",
  };
}
