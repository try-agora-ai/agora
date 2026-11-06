import {
  CircleAlert,
  FileSpreadsheet,
  FileText,
  Image,
  LoaderCircle,
  Presentation,
  Scissors,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils.ts";
import { Badge } from "./badge.tsx";

const LOOK = {
  uploading: { variant: "accent", icon: LoaderCircle, label: "Uploading" },
  queued: { variant: "outline", icon: undefined, label: "Queued" },
  indexed: { variant: "secondary", icon: undefined, label: "Indexed" },
  cut: { variant: "outline", icon: Scissors, label: "Indexed · cut" },
  skipped: { variant: "outline", icon: undefined, label: "Skipped" },
  failed: { variant: "destructive", icon: CircleAlert, label: "Failed" },
} as const;

type Props = {
  /** pen.dev: State=Uploading|Queued|Indexed|Cut|Skipped|Failed. */
  state: keyof typeof LOOK;
  name: string;
  /** The size and who uploaded it when, or where a Connection's document sits. */
  meta: string;
  /** What the state means for the file. */
  detail: string;
  /** The icon of the type: a sheet for CSV, slides for PPTX, a picture for an image, a page for the rest. */
  kind: "csv" | "pptx" | "image" | "text";
  /** #298: while uploading, the percent of the file sent once the browser tells it. */
  progress?: number | undefined;
  /** #316: a file an Owner may remove; without it, the row has no Remove. */
  onRemove?: (() => void) | undefined;
};

const ICONS = { csv: FileSpreadsheet, pptx: Presentation, image: Image, text: FileText } as const;

/**
 * pen.dev: Library / Document row (State=Uploading|Queued|Indexed|Cut|Skipped|Failed), design/240-library-connections.
 * A file of Files, or a document a Connection cut or skipped (#298). Uploading has the bar of the sending, filled to
 * the percent sent (#298), and moving without one until the browser tells it.
 */
export function DocumentRow({ state, name, meta, detail, kind, progress, onRemove }: Props) {
  const look = LOOK[state];
  const Icon = ICONS[kind];
  return (
    <li
      aria-label={name}
      className="grid min-h-15 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-md px-4 py-2 @min-[720px]:flex"
    >
      <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
        <Icon className="size-4 text-muted-foreground" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm leading-normal font-medium wrap-anywhere @min-[720px]:truncate">{name}</span>
        <span className="text-xs leading-normal wrap-anywhere text-muted-foreground">{meta}</span>
      </div>
      <div className="col-span-3 row-start-2 flex min-w-0 flex-col items-start gap-1 @min-[720px]:w-90 @min-[720px]:shrink-0">
        <Badge variant={look.variant} icon={look.icon}>
          {look.label}
        </Badge>
        {state === "uploading" &&
          (progress === undefined ? (
            <span aria-hidden className="h-1 w-50 overflow-hidden rounded-full bg-muted">
              <span className="block h-1 w-2/5 animate-pulse rounded-full bg-primary" />
            </span>
          ) : (
            <span
              role="progressbar"
              aria-label={`Uploading ${name}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress}
              className="h-1 w-50 overflow-hidden rounded-full bg-muted"
            >
              <span className="block h-1 rounded-full bg-primary" style={{ width: `${progress}%` }} />
            </span>
          ))}
        <span
          className={cn("text-xs leading-normal", state === "failed" ? "text-destructive" : "text-muted-foreground")}
        >
          {detail}
        </span>
      </div>
      {onRemove !== undefined && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="col-start-3 row-start-1"
          aria-label={`Remove ${name}`}
          onClick={onRemove}
        >
          <Trash2 aria-hidden className="text-muted-foreground" />
        </Button>
      )}
    </li>
  );
}
