import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils.ts";

/** A failed reading, with the same inline action as a run that needs attention (#452). */
export function LoadError({
  message,
  onRetry,
  className,
  pending = false,
}: {
  message: string;
  onRetry: () => void | Promise<void>;
  className?: string;
  pending?: boolean;
}) {
  const [retrying, setRetrying] = useState(false);
  return (
    <div role="alert" className={cn("flex flex-wrap items-center gap-2 text-13 text-muted-foreground", className)}>
      <span>{message}</span>
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto p-0 text-13"
        disabled={pending || retrying}
        onClick={async () => {
          setRetrying(true);
          try {
            await onRetry();
          } finally {
            setRetrying(false);
          }
        }}
      >
        Try again
      </Button>
    </div>
  );
}
