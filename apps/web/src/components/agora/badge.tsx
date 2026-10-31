import type { LucideIcon } from "lucide-react";
import { Badge as BadgePrimitive } from "@/components/ui/badge";
import { cn } from "@/lib/utils.ts";

const LOOK = {
  secondary: "bg-secondary text-foreground",
  outline: "border-border bg-transparent text-muted-foreground",
  accent: "bg-accent text-accent-foreground",
  destructive: "border-destructive bg-transparent text-destructive",
  // #176 (#111): beside an agent's name in its message; 20 px high, as Figma's 1 × 6 px padding on an 18 px line.
  agent: "h-5 rounded-sm bg-agent-tint px-1.5 font-normal text-primary",
};

type Props = {
  variant: keyof typeof LOOK;
  /** The glyph before the label, off by default. */
  icon?: LucideIcon;
  children: string;
};

/** pen.dev: Controls / Badge (Variant=Secondary|Outline|Accent|Destructive|Agent), a short state next to a row. */
export function Badge({ variant, icon: Icon, children }: Props) {
  return (
    // #482: the variant as a state attribute, so a test tells the badges apart without reading their classes.
    <BadgePrimitive
      data-variant={variant}
      className={cn("h-5.5 rounded-full px-2 text-xs leading-normal font-medium", LOOK[variant])}
    >
      {Icon && <Icon aria-hidden />}
      {children}
    </BadgePrimitive>
  );
}
