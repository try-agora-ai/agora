import { cn } from "@/lib/utils.ts";

type Props = {
  /** Ivory on the mineral background and on the painting; ink on light. */
  color: "ivory" | "ink";
  /** The page heading where the wordmark names the page. */
  as?: "h1" | "p";
  className?: string;
};

/** pen.dev: Brand / Wordmark (Color=Ivory|Ink), the typographic logo of the Branding file: "Agora", no accent. */
export function Wordmark({ color, as: Tag = "p", className }: Props) {
  return (
    <Tag
      className={cn(
        "font-serif text-[38px] leading-[1.02]",
        color === "ivory" ? "text-sidebar-foreground" : "text-foreground",
        className,
      )}
    >
      Agora
    </Tag>
  );
}
