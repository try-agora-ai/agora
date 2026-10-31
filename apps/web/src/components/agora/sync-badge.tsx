import { CircleAlert, LoaderCircle, RefreshCw, Unplug } from "lucide-react";
import { Badge } from "./badge.tsx";

/** pen.dev: the State of Library / Sync summary, and of a Connection in Library → Connections (#426). */
export type SyncState = "connecting" | "syncing" | "synced" | "sync-error" | "needs-reconnecting";

const BADGES = {
  connecting: { variant: "accent", icon: LoaderCircle, label: "Connecting" },
  syncing: { variant: "accent", icon: RefreshCw, label: "Syncing" },
  synced: { variant: "secondary", icon: undefined, label: "Synced" },
  "sync-error": { variant: "destructive", icon: CircleAlert, label: "Sync error" },
  "needs-reconnecting": { variant: "destructive", icon: Unplug, label: "Needs reconnecting" },
} as const;

/** What a sync state reads, as its badge and as the status of the Connection's row. */
export const syncLabel = (state: SyncState) => BADGES[state].label;

/** The badge of a sync state, in the summary of the Connection's page. */
export function SyncBadge({ state }: { state: SyncState }) {
  const look = BADGES[state];
  return (
    <Badge variant={look.variant} icon={look.icon}>
      {look.label}
    </Badge>
  );
}
