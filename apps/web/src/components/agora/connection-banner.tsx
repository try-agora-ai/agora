import { CircleAlert, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils.ts";
import { WorkingDots } from "./working-dots.tsx";

export type ConnectionBannerState = "connecting" | "reconnecting" | "still-reconnecting" | "offline";

// design/121-reconnect: the text is fixed per state; the code picks the state.
const LOOK = {
  connecting: { title: "Connecting…", detail: "Messages you send will go out once Agora is connected." },
  reconnecting: { title: "Reconnecting…", detail: "Messages you send will go out when the connection is back." },
  "still-reconnecting": {
    title: "Still reconnecting…",
    detail: "New messages may be delayed. Yours are saved and will be sent.",
  },
  offline: {
    title: "You're offline.",
    detail: "Check your internet connection. Messages will be sent when you're back online.",
  },
} satisfies Record<ConnectionBannerState, { title: string; detail: string }>;

type Props = {
  state: ConnectionBannerState;
  /** Opens a connection now; offered only in Still reconnecting. */
  onTryNow: () => void;
};

/**
 * pen.dev: Feedback / Connection banner (design/spike-pen/agora.lib.pen, #121). Its Layout is not a prop: the band
 * picks it by its own width, with a container query, as the design asks. Inline from 720 px is one row 44 high;
 * Stacked below puts the detail under the title and Try now under both. The detail wraps instead of running under
 * Try now. Never takes the focus; Try now is in the Tab order.
 */
export function ConnectionBanner({ state, onTryNow }: Props) {
  const look = LOOK[state];
  return (
    <div className="@container shrink-0">
      <div
        role="status"
        aria-label="Connection"
        className={cn(
          "grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-0.5 rounded-lg border border-border pt-3 pr-3 pb-2 pl-4 text-[13px] leading-[1.5]",
          "@min-[720px]:grid-cols-[auto_minmax(0,1fr)_auto] @min-[720px]:items-center @min-[720px]:py-1.5 @min-[720px]:pr-2",
          state === "still-reconnecting" ? "bg-secondary" : "bg-muted",
        )}
      >
        <span className="flex h-5 items-center @min-[720px]:h-8">
          {state === "still-reconnecting" ? (
            <CircleAlert aria-hidden="true" className="size-4 text-foreground" />
          ) : state === "offline" ? (
            <WifiOff aria-hidden="true" className="size-4 text-foreground" />
          ) : (
            <WorkingDots />
          )}
        </span>
        <p className="flex flex-col gap-0.5 @min-[720px]:flex-row @min-[720px]:gap-1.5 @min-[720px]:py-1.5">
          <span className="font-medium text-foreground">{look.title}</span>{" "}
          <span className="text-muted-foreground">{look.detail}</span>
        </p>
        {state === "still-reconnecting" && (
          <Button
            variant="ghost"
            className="col-start-2 h-8 justify-self-start px-0.5 @min-[720px]:col-start-3 @min-[720px]:row-start-1 @min-[720px]:px-4"
            onClick={onTryNow}
          >
            Try now
          </Button>
        )}
      </div>
    </div>
  );
}
