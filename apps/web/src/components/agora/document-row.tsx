import { CircleAlert, FileSpreadsheet, FileText, LoaderCircle, Presentation, Scissors } from "lucide-react";
import { cn } from "@/lib/utils.ts";
import { Badge } from "./badge.tsx";

const LOOK = {
  uploading: { variant: "accent", icon: LoaderCircle, label: "Uploading" },
  queued: { variant: "outline", icon: undefined, label: "Queued" },
  indexed: { variant: "secondary", icon: undefined, label: "Indexed" },
  cut: { variant: "outline", icon: Scissors, label: "Indexed · cut" },
  failed: { variant: "destructive", icon: CircleAlert, label: "Failed" },
} as const;

type Props = {
  /** pen.dev: State=Uploading|Queued|Indexed|Cut|Failed; Skipped, of a Connection's document, has no list yet. */
  state: keyof typeof LOOK;
  name: string;
  /** The size, and when it was uploaded. */
  meta: string;
  /** What the state means for the file. */
  detail: string;
  /** The icon of the type: a sheet for CSV, slides for PPTX, a page for the rest. */
  kind: "csv" | "pptx" | "text";
};

/**
 * pen.dev: Library / Document row (State=Uploading|Queued|Indexed|Cut|Skipped|Failed), design/240-library-connections.
 * A file of Files. Uploading has the bar of the sending, which moves without a percentage: the browser's `fetch` does
 * not tell how much was sent.
 */
export function DocumentRow({ state, name, meta, detail, kind }: Props) {
  const look = LOOK[state];
  const Icon = kind === "csv" ? FileSpreadsheet : kind === "pptx" ? Presentation : FileText;
  return (
    <li aria-label={name} className="flex min-h-15 items-center gap-3 rounded-md px-4 py-2">
      <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
        <Icon className="size-4 text-muted-foreground" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm leading-normal font-medium">{name}</span>
        <span className="text-xs leading-normal text-muted-foreground">{meta}</span>
      </div>
      <div className="flex w-90 shrink-0 flex-col items-start gap-1">
        <Badge variant={look.variant} icon={look.icon}>
          {look.label}
        </Badge>
        {state === "uploading" && (
          <span aria-hidden className="h-1 w-50 overflow-hidden rounded-full bg-muted">
            <span className="block h-1 w-2/5 animate-pulse rounded-full bg-primary" />
          </span>
        )}
        <span
          className={cn("text-xs leading-normal", state === "failed" ? "text-destructive" : "text-muted-foreground")}
        >
          {detail}
        </span>
      </div>
    </li>
  );
}
