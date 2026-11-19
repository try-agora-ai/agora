import type { ModelSubscriptionDeviceCode, ModelSubscriptionResponse } from "@agora/contracts";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import {
  type ApiClient,
  type ApiFailure,
  connectModelSubscription,
  disconnectModelSubscription,
  fetchModelSubscription,
  pollModelSubscription,
} from "@/lib/api.ts";
import { formatDate, formatDateTime } from "@/lib/date-format.ts";

type Props = {
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
};

/**
 * #1166 (ADR-0133): Manage → Models → Subscriptions, the workspace's ChatGPT subscription. The Owner connects it by
 * device code: the page shows the sign-in page and the code, and asks the API at the provider's interval until the
 * vault has the credential. Nothing shows for whoever the API answers 404 (the feature off, or not an Owner).
 */
export function ModelSubscriptionSection({ client, failureText, onSignedOut }: Props) {
  /** `undefined` until read; `null` when there is no such section. */
  const [subscription, setSubscription] = useState<ModelSubscriptionResponse | null | undefined>(undefined);
  /** The device code of the attempt this page started, while it waits. */
  const [code, setCode] = useState<ModelSubscriptionDeviceCode | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Why the reading failed; `null` while it has not. */
  const [readError, setReadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reading = useReadRetry(
    // Stryker disable next-line ArrayDeclaration: the page is given one client for its whole life.
    useCallback((signal: AbortSignal) => fetchModelSubscription(client, signal), [client]),
    (result) => {
      if (result.ok) {
        setReadError(null);
        return setSubscription(result.value);
      }
      if (result.failure === "unauthenticated") return onSignedOut();
      setReadError(failureText(result.failure));
    },
  );
  const { retry } = reading;

  const waiting = subscription?.state === "connecting";
  const interval = code?.intervalSeconds ?? 5;
  useEffect(() => {
    if (!waiting) return;
    // The provider's interval between two asks; the vault refuses to ask faster anyway.
    const timer = setTimeout(async () => {
      const result = await pollModelSubscription(client);
      if (!result.ok) {
        if (result.failure === "unauthenticated") return onSignedOut();
        if (result.failure === "refused") {
          setCode(null);
          // 404: the section is gone for this person (the feature off); 409: nothing waits any more, perhaps another
          // page finished it, so the subscription is read again.
          if (result.code === "not_found") return setSubscription(null);
          // Back to reading: its failure shows with Try again, instead of the attempt that ended.
          setSubscription(undefined);
          return retry();
        }
        // A moment's trouble: ask again at the next interval.
        return setSubscription({ provider: "openai-codex", state: "connecting" });
      }
      const answer = result.value;
      if (answer.status === "connected") {
        setCode(null);
        setNotice(null);
        return setSubscription(answer.subscription);
      }
      if (answer.status === "denied" || answer.status === "expired") {
        setCode(null);
        setSubscription({ provider: "openai-codex", state: "not_connected" });
        return setNotice(
          answer.status === "denied"
            ? "The sign-in was refused. Connect again to start over."
            : "The code expired before the sign-in finished. Connect again to get a new one.",
        );
      }
      // Pending or slowed down: a new object, so the effect waits another interval.
      setSubscription({ provider: "openai-codex", state: "connecting" });
    }, interval * 1000);
    return () => clearTimeout(timer);
  }, [client, waiting, interval, subscription, onSignedOut, retry]);

  async function connect() {
    setBusy(true);
    setNotice(null);
    const result = await connectModelSubscription(client);
    setBusy(false);
    if (result.ok) {
      setCode(result.value);
      return setSubscription({ provider: "openai-codex", state: "connecting" });
    }
    if (result.failure === "unauthenticated") return onSignedOut();
    if (result.failure === "refused" && result.code === "not_found") return setSubscription(null);
    setNotice(result.failure === "refused" ? result.message : failureText(result.failure));
  }

  async function disconnect() {
    setBusy(true);
    setNotice(null);
    const result = await disconnectModelSubscription(client);
    setBusy(false);
    if (result.ok) return setSubscription({ provider: "openai-codex", state: "not_connected" });
    if (result.failure === "unauthenticated") return onSignedOut();
    if (result.failure === "refused" && result.code === "not_found") return setSubscription(null);
    setNotice(result.failure === "refused" ? result.message : failureText(result.failure));
  }

  if (subscription === undefined && readError !== null) {
    return (
      <section
        aria-labelledby="subscriptions-heading"
        className="flex flex-col gap-2 rounded-xl border border-border px-4 py-3"
      >
        <h2 id="subscriptions-heading" className="text-sm font-semibold">
          ChatGPT subscription
        </h2>
        <p role="alert" className="text-sm text-destructive">
          {readError}
        </p>
        <div>
          <Button variant="outline" onClick={retry} disabled={reading.pending}>
            Try again
          </Button>
        </div>
      </section>
    );
  }
  if (!subscription) return null;
  return (
    <section aria-labelledby="subscriptions-heading" className="flex flex-col rounded-xl border border-border">
      <div className="flex flex-col gap-1 border-b border-border px-4 py-3">
        <h2 id="subscriptions-heading" className="text-sm font-semibold">
          ChatGPT subscription
        </h2>
        <p className="text-13 text-muted-foreground">
          Connect the workspace's ChatGPT account. Agents start using it in a later release.
        </p>
      </div>
      <div className="flex flex-col gap-3 px-4 py-3">
        {notice !== null && (
          <p role="alert" className="text-sm text-destructive">
            {notice}
          </p>
        )}
        {subscription.state === "not_connected" && (
          <div>
            <Button onClick={() => void connect()} disabled={busy}>
              Connect
            </Button>
          </div>
        )}
        {subscription.state === "connecting" &&
          (code ? (
            <div className="flex flex-col gap-2">
              <p className="text-sm">
                Open{" "}
                <a href={code.verificationUri} target="_blank" rel="noreferrer" className="underline">
                  the ChatGPT sign-in page
                </a>{" "}
                and enter this code:
              </p>
              <code className="font-mono text-lg font-semibold tracking-widest">{code.userCode}</code>
              <p role="status" className="text-13 text-muted-foreground">
                Waiting for you to approve. The code works until {formatDateTime(new Date(code.expiresAt))}.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <p role="status" className="text-13 text-muted-foreground">
                A sign-in started on another page is waiting.
              </p>
              <div>
                <Button variant="outline" onClick={() => void connect()} disabled={busy}>
                  Start again
                </Button>
              </div>
            </div>
          ))}
        {subscription.state === "connected" && (
          <div className="flex flex-col gap-2">
            <p className="text-sm">
              Connected as {subscription.account.email ?? subscription.account.id} since{" "}
              {formatDate(new Date(subscription.connectedAt))}.
            </p>
            {!subscription.valid && (
              <p role="alert" className="text-sm text-destructive">
                ChatGPT stopped accepting this subscription. Disconnect it and connect again.
              </p>
            )}
            <div>
              <Button variant="outline" onClick={() => void disconnect()} disabled={busy}>
                Disconnect
              </Button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
