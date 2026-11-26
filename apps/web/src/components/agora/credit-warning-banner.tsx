import { CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";

type Props = {
  /** The share of the cycle's credits the workspace used (ADR-0160). */
  threshold: 50 | 80 | 100;
  /** Manage → Billing, offered to whoever sees it: an Owner or a Manager (ADR-0153, #1378). */
  onOpenBilling?: (() => void) | undefined;
};

/**
 * #1351 (ADR-0160): the band of the cycle's credits, under the header as the connection's (#121). At 50 and 80% it
 * shows in Manage to an Owner; at 100%, in all of Work to an Owner and a Manager. Never takes the focus.
 */
export function CreditWarningBanner({ threshold, onOpenBilling }: Props) {
  const title =
    threshold === 100
      ? "This workspace has used all of this cycle's credits."
      : `This workspace has used ${threshold}% of this cycle's credits.`;
  const detail =
    threshold === 100
      ? "Agents don't start new requests when no credits are left."
      : "Agents stop starting new requests when the credits run out.";
  return (
    <div className="@container shrink-0">
      <div
        role="status"
        aria-label="Credits"
        className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-0.5 rounded-lg border border-border bg-secondary pt-3 pr-3 pb-2 pl-4 text-13 leading-normal @min-[720px]:grid-cols-[auto_minmax(0,1fr)_auto] @min-[720px]:items-center @min-[720px]:py-1.5 @min-[720px]:pr-2"
      >
        <span className="flex h-5 items-center @min-[720px]:h-8">
          <CircleAlert aria-hidden="true" className="size-4 text-foreground" />
        </span>
        <p className="flex flex-col gap-0.5 @min-[720px]:flex-row @min-[720px]:gap-1.5 @min-[720px]:py-1.5">
          <span className="font-medium text-foreground">{title}</span>{" "}
          <span className="text-muted-foreground">{detail}</span>
        </p>
        {onOpenBilling && (
          <Button
            variant="ghost"
            className="col-start-2 h-8 justify-self-start px-0.5 @min-[720px]:col-start-3 @min-[720px]:row-start-1 @min-[720px]:px-4"
            onClick={onOpenBilling}
          >
            Go to Billing
          </Button>
        )}
      </div>
    </div>
  );
}
