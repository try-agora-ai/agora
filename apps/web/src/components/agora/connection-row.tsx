import { CircleAlert, LoaderCircle, RefreshCw, Unplug } from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "./badge.tsx";
import { type Provider, ProviderMark } from "./provider-mark.tsx";

/** pen.dev: the State of Library / Connection row and Library / Sync summary, but Not connected, which has no badge. */
export type SyncState = "connecting" | "syncing" | "synced" | "sync-error" | "needs-reconnecting";

const BADGES = {
  connecting: { variant: "accent", icon: LoaderCircle, label: "Connecting" },
  syncing: { variant: "accent", icon: RefreshCw, label: "Syncing" },
  synced: { variant: "secondary", icon: undefined, label: "Synced" },
  "sync-error": { variant: "destructive", icon: CircleAlert, label: "Sync error" },
  "needs-reconnecting": { variant: "destructive", icon: Unplug, label: "Needs reconnecting" },
} as const;

/** The badge of a sync state, in the row of the list and in the summary of the Connection's page. */
export function SyncBadge({ state }: { state: SyncState }) {
  const look = BADGES[state];
  return (
    <Badge variant={look.variant} icon={look.icon}>
      {look.label}
    </Badge>
  );
}

type Props = {
  provider: Provider;
  name: string;
  /** "Connected by X on …", or, not connected, what the provider brings. */
  meta: string;
  /** The badge and the line under it; none while not connected. */
  status?: { state: SyncState; detail: string };
  /** Connect, Manage or Reconnect. */
  action: ReactNode;
};

/**
 * pen.dev: Library / Connection row (State=Not connected|Connecting|Syncing|Synced|Sync error|Needs reconnecting),
 * design/240-library-connections. One Connection of Library → Connections.
 */
export function ConnectionRow({ provider, name, meta, status, action }: Props) {
  return (
    <li aria-label={name} className="flex min-h-18 items-center gap-4 rounded-md px-4 py-3">
      <ProviderMark provider={provider} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm leading-normal font-semibold">{name}</span>
        <span className="text-13 leading-5 text-muted-foreground">{meta}</span>
      </div>
      {status && (
        <div className="flex w-70 shrink-0 flex-col items-start gap-1">
          <SyncBadge state={status.state} />
          <span className="text-xs leading-normal text-muted-foreground">{status.detail}</span>
        </div>
      )}
      <div className="flex w-34 shrink-0 justify-end">{action}</div>
    </li>
  );
}
