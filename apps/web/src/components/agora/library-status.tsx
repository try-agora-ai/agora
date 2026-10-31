import type { ReactNode } from "react";

type Props = {
  children: ReactNode;
  /** `attention` marks what asks for the Owner, as Needs reconnecting. */
  tone?: "neutral" | "attention";
};

/** Prototype: Library / LibraryStatus (agora-design-system#8, #423), the state of a Library item, after a dot. */
export function LibraryStatus({ children, tone = "neutral" }: Props) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs leading-5 whitespace-nowrap text-muted-foreground">
      <span
        aria-hidden
        className={`size-1.25 shrink-0 rounded-full ${tone === "attention" ? "bg-destructive" : "bg-muted-foreground"}`}
      />
      {children}
    </span>
  );
}
