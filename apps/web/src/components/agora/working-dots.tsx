import { cn } from "@/lib/utils.ts";

type Props = {
  /** The dots' colour: `muted-foreground`, or the sidebar's own in its list of Rooms (#91). */
  dotClassName?: string;
};

/**
 * Figma: Conversation / Working dots (363:14841). Three 5 px dots that read as "working…"; they pulse in sequence in
 * a 1.2 s loop and stay still with reduced motion (the global rule in index.css).
 */
export function WorkingDots({ dotClassName = "bg-muted-foreground" }: Props) {
  return (
    <span aria-hidden="true" data-slot="working-dots" className="flex h-1.25 w-5.25 shrink-0 items-center gap-0.75">
      {[0, 400, 800].map((delay) => (
        <span
          key={delay}
          className={cn("working-dot size-1.25 rounded-full", dotClassName)}
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </span>
  );
}
