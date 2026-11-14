import { Bell, BellOff, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import type { ApiClient } from "@/lib/api.ts";
import { type PushState, readPushState, turnPushOff, turnPushOn } from "@/lib/web-push.ts";
import { DialogCloseButton, DialogSurface } from "./dialog-surface.tsx";

/** ADR-0124: this browser's notifications, read once and changed by the person. */
function usePushState(client: ApiClient, active: boolean) {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!active) return;
    let current = true;
    void readPushState(client)
      .catch((): PushState => "unsupported")
      .then((read) => {
        if (current) setState(read);
      });
    return () => {
      current = false;
    };
  }, [client, active]);
  const change = async (on: boolean) => {
    setBusy(true);
    try {
      setState(await (on ? turnPushOn(client) : turnPushOff(client)));
    } catch {
      setState("off");
    } finally {
      setBusy(false);
    }
  };
  return { state, busy, change };
}

const dismissedKey = (userId: string) => `agora:push-prompt-dismissed:${userId}`;

/**
 * ADR-0124: the gentle offer on "Waiting on you": only while this browser can be told and is not, until the person
 * turns it on or says not now (kept in this browser).
 */
export function PushPrompt({ client, userId }: { client: ApiClient; userId: string }) {
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(dismissedKey(userId)) !== null;
    } catch {
      return false;
    }
  });
  const { state, busy, change } = usePushState(client, !dismissed);
  if (dismissed || state !== "off") return null;
  const dismiss = () => {
    // A blocked browser store only means the offer comes back next time.
    rememberDismissal(dismissedKey(userId));
    setDismissed(true);
  };
  // ADR-0126: one compact line under the header, dismissed for good with its X.
  return (
    <section
      aria-label="Browser notifications"
      className="flex items-center gap-2 px-3 text-xs leading-normal text-muted-foreground"
    >
      <Bell aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">Get a browser notification when something needs you.</span>
      <Button size="sm" variant="link" className="h-auto p-0 text-xs" disabled={busy} onClick={() => void change(true)}>
        Turn on
      </Button>
      <Button size="icon-xs" variant="ghost" aria-label="Not now" onClick={dismiss}>
        <X aria-hidden />
      </Button>
    </section>
  );
}

const EXPLAINED: Record<PushState, string> = {
  unsupported: "This browser can't show notifications from Agora.",
  unavailable: "Browser notifications aren't set up on this server.",
  denied: "Notifications are blocked for Agora in this browser. Allow them in the browser's site settings.",
  off: "Get a notification when an agent needs your approval, is waiting on you, or someone mentions you.",
  on: "You get a notification when an agent needs your approval, is waiting on you, or someone mentions you.",
};

/**
 * ADR-0124: Notifications, from the account menu: this browser's notifications on or off. They say who and where,
 * never what was written, and don't come while Agora is open.
 */
export function NotificationsDialog({
  client,
  open,
  onClose,
}: {
  client: ApiClient;
  open: boolean;
  onClose: () => void;
}) {
  const { state, busy, change } = usePushState(client, open);
  const togglable = state === "on" || state === "off";
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogSurface className="flex flex-col gap-4 sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-base leading-6 font-semibold">Notifications</DialogTitle>
          <DialogDescription>
            Browser notifications say who needs you and where, never what was written. They don't come while Agora is
            open.
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-start gap-3">
          {state === "on" ? (
            <Bell aria-hidden className="mt-0.5 size-4 shrink-0" />
          ) : (
            <BellOff aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          )}
          <p id="push-state" className="min-w-0 flex-1 text-13 leading-normal">
            {state === null ? "Checking this browser…" : EXPLAINED[state]}
          </p>
          {togglable && (
            <Switch
              aria-label="Browser notifications"
              aria-describedby="push-state"
              checked={state === "on"}
              disabled={busy}
              onCheckedChange={(checked) => void change(checked)}
            />
          )}
        </div>
        <DialogCloseButton />
      </DialogSurface>
    </Dialog>
  );
}

/** Whether the dismissal was kept: false where the browser blocks its store, and the offer comes back next time. */
function rememberDismissal(key: string): boolean {
  try {
    localStorage.setItem(key, "1");
    return true;
  } catch {
    return false;
  }
}
