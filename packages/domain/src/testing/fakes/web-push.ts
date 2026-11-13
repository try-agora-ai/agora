import type { PushMessage, PushSubscriptionTarget, WebPush } from "../../ports/web-push.ts";

/** The push service faked: keeps what it accepted, answers `gone` for the endpoints told, and fails when told. */
export class FakeWebPush implements WebPush {
  readonly publicKey = "BFakePublicKeyForTests";
  readonly sent: Array<{ endpoint: string; message: PushMessage }> = [];
  private readonly gone = new Set<string>();
  private failure: Error | undefined;

  /** The service answers that this subscription no longer exists. */
  forget(endpoint: string): this {
    this.gone.add(endpoint);
    return this;
  }

  /** The next send rejects with `error`. */
  failNext(error: Error): this {
    this.failure = error;
    return this;
  }

  async send(target: PushSubscriptionTarget, message: PushMessage): Promise<"sent" | "gone"> {
    const failure = this.failure;
    this.failure = undefined;
    if (failure) throw failure;
    if (this.gone.has(target.endpoint)) return "gone";
    this.sent.push({ endpoint: target.endpoint, message });
    return "sent";
  }
}
