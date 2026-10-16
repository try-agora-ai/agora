import { CircleAlert, Info } from "lucide-react";
import { cn } from "@/lib/utils.ts";

type Props = {
  /** Error: a failure that stays until the next attempt. Info: context for what the person is about to do. */
  variant?: "error" | "info";
  children: string;
};

/** pen.dev: Feedback / Notice (Variant=Info|Error), in the place it is about. */
export function Notice({ variant = "error", children }: Props) {
  const Icon = variant === "error" ? CircleAlert : Info;
  return (
    <p
      role={variant === "error" ? "alert" : "note"}
      className={cn(
        "flex gap-2 rounded-md p-3 text-[13px] leading-[1.5]",
        variant === "error" ? "border border-destructive text-destructive" : "bg-accent text-foreground",
      )}
    >
      <Icon
        aria-hidden
        className={cn("mt-0.5 size-4 shrink-0", variant === "error" ? "text-destructive" : "text-accent-foreground")}
      />
      <span className="min-w-0 flex-1">{children}</span>
    </p>
  );
}
