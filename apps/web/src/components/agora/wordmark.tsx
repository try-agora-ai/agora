import { cn } from "@/lib/utils.ts";

type Props = {
  /** Ivory on the mineral background and on the painting; ink on light. */
  color: "ivory" | "ink";
  abbreviated?: boolean;
  /** The page heading where the wordmark names the page. */
  as?: "h1" | "p";
  className?: string;
};

/** pen.dev: Brand / Wordmark (Color=Ivory|Ink), the typographic logo of the Branding file: "Agora", no accent. */
export function Wordmark({ color, as: Tag = "p", className, abbreviated = false }: Props) {
  return (
    <Tag
      aria-label={abbreviated ? "Agora" : undefined}
      className={cn(
        "font-serif text-38 leading-wordmark",
        color === "ivory" ? "text-sidebar-foreground" : "text-foreground",
        className,
      )}
    >
      {abbreviated ? "A" : "Agora"}
    </Tag>
  );
}
