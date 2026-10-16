import { useCallback, useEffect, useReducer, useState } from "react";
import type { ConnectionBannerState } from "@/components/agora/connection-banner.tsx";
import type { Realtime, RealtimeStatus } from "@/lib/realtime.ts";

// #121: a drop shorter than this shows nothing; past the second, the band offers Try now.
const SHOW_AFTER_MS = 5_000;
const STILL_AFTER_MS = 20_000;
// An attempt from Try now or the network coming back that neither gets ready nor fails gives the band back to the time
// since the drop, so Try now is offered again.
const TRYING_FOR_MS = 10_000;

/**
 * Which state of the connection band to show, or `null` for none (design/121-reconnect/README.md, "Estados"). It
 * follows the time since the connection went down, not each attempt: between attempts the client goes offline and
 * connecting again, and the band would blink. With no Room followed there is no connection to show, only the
 * browser being offline (#122, the orchestrator's decision on question 3 of #121).
 */
export function useConnectionBanner(realtime: Realtime): {
  state: ConnectionBannerState | null;
  tryNow: () => void;
} {
  const [online, setOnline] = useState(() => navigator.onLine);
  const [status, setStatus] = useState<RealtimeStatus>("idle");
  const [downSince, setDownSince] = useState<number | null>(null);
  const [everOpen, setEverOpen] = useState(false);
  // A connection opened on purpose (Try now, or the browser back online) is on its way.
  const [trying, setTrying] = useState(false);
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    let down = false;
    let timers: Array<ReturnType<typeof setTimeout>> = [];
    const stopTimers = () => {
      for (const timer of timers) clearTimeout(timer);
      timers = [];
    };
    const stopListening = realtime.onStatus((next) => {
      setStatus(next);
      if (next === "open" || next === "idle") {
        down = false;
        stopTimers();
        setDownSince(null);
      } else if (!down) {
        down = true;
        setDownSince(Date.now());
        // Counted from the drop itself, not from the render that follows it, which may come later.
        timers = [SHOW_AFTER_MS, STILL_AFTER_MS].map((ms) => setTimeout(rerender, ms));
      }
      if (next === "open") setEverOpen(true);
      if (next === "idle") setEverOpen(false);
      if (next !== "connecting") setTrying(false);
    });
    return () => {
      stopListening();
      stopTimers();
    };
  }, [realtime]);

  useEffect(() => {
    if (!trying) return;
    const timer = setTimeout(() => setTrying(false), TRYING_FOR_MS);
    return () => clearTimeout(timer);
  }, [trying]);

  const tryNow = useCallback(() => {
    if (realtime.retryNow()) setTrying(true);
  }, [realtime]);

  useEffect(() => {
    const goOffline = () => setOnline(false);
    const goOnline = () => {
      setOnline(true);
      // The network is back: no reason to wait for the next attempt, and a connection still taken as open is only
      // trusted again once the server says ready.
      if (realtime.reconnectNow()) setTrying(true);
    };
    window.addEventListener("offline", goOffline);
    window.addEventListener("online", goOnline);
    return () => {
      window.removeEventListener("offline", goOffline);
      window.removeEventListener("online", goOnline);
    };
  }, [realtime]);

  return { state: stateOf(), tryNow };

  function stateOf(): ConnectionBannerState | null {
    // MDN: navigator.onLine can be wrong, so offline is only a notice and changes nothing else.
    if (!online) return "offline";
    if (status === "open" || status === "idle" || downSince === null) return null;
    if (trying) return "reconnecting";
    const down = Date.now() - downSince;
    if (down >= STILL_AFTER_MS) return "still-reconnecting";
    if (down >= SHOW_AFTER_MS) return everOpen ? "reconnecting" : "connecting";
    return null;
  }
}
