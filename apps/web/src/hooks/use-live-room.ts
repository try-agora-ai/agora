import { useSyncExternalStore } from "react";
import type { LiveRoom } from "@/lib/live-room.ts";

/** #467: who is typing in the open Room, for what shows it alone. */
export const useLiveTyping = (live: LiveRoom) => useSyncExternalStore(live.subscribe, live.typing);

/** #467: who is present in the open Room, for what shows it alone. */
export const useLivePresent = (live: LiveRoom) => useSyncExternalStore(live.subscribe, live.present);
