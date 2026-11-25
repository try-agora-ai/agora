import type { AttachmentResponse } from "@agora/contracts";
import {
  Braces,
  FileType as FilePdf,
  FileText,
  ImageIcon,
  Loader2,
  type LucideIcon,
  Paperclip,
  Presentation,
  Sheet,
  TriangleAlert,
  X,
} from "lucide-react";
import { type FileType, fileTypeOf } from "@/lib/attachments.ts";
import { cn } from "@/lib/utils.ts";

/**
 * A file of the message being written: on its way to the Room until `attachment` is there. #1297: an image chosen
 * here has `preview`, the object URL of its thumbnail, released when it leaves the composer. `failed`: a file the
 * Room refused, which stays on sight, marked, until it is removed, and is not sent (#1297 for images, #1380 for all).
 */
export type DraftFile = {
  key: string;
  name: string;
  attachment: AttachmentResponse | null;
  preview: string | null;
  failed: boolean;
};

type Props = {
  files: DraftFile[];
  onRemove: (key: string) => void;
};

// #1380: each type its colored tile (docs/DESIGN.md); an image with no thumbnail and an unknown type stay neutral.
const ICONS: Record<FileType, { Icon: LucideIcon; tile: string }> = {
  image: { Icon: ImageIcon, tile: "bg-muted text-muted-foreground" },
  document: { Icon: FileText, tile: "bg-file-document text-file-icon-foreground" },
  spreadsheet: { Icon: Sheet, tile: "bg-file-spreadsheet text-file-icon-foreground" },
  presentation: { Icon: Presentation, tile: "bg-file-presentation text-file-icon-foreground" },
  pdf: { Icon: FilePdf, tile: "bg-file-pdf text-file-icon-foreground" },
  code: { Icon: Braces, tile: "bg-file-code text-file-icon-foreground" },
  other: { Icon: Paperclip, tile: "bg-muted text-muted-foreground" },
};

/** What is happening to the file, over its card: on its way, or refused. */
function Progress({ file }: { file: DraftFile }) {
  if (file.failed) {
    return (
      <span className="absolute inset-0 flex flex-col items-center justify-center gap-0.5 bg-background/85 text-center text-11 leading-tight font-medium text-destructive">
        <TriangleAlert aria-hidden className="size-4" />
        Not attached
      </span>
    );
  }
  if (file.attachment !== null) return null;
  return (
    <span className="absolute inset-0 flex items-center justify-center bg-background/60">
      <Loader2 aria-hidden data-slot="attaching" className="size-4 animate-spin" />
    </span>
  );
}

/**
 * #709: the files of the message; each one leaves it by its own button. #1380: one row of square cards inside the
 * composer, as in the founder's reference: an image fills its card, cropped and not stretched (#1297); any other file
 * shows its type's icon and its name, cut short on sight and whole in its title. The row scrolls sideways.
 */
export function ComposerFiles({ files, onRemove }: Props) {
  if (files.length === 0) return null;
  return (
    <ul aria-label="Attachments" className="-m-1 flex flex-nowrap gap-2 overflow-x-auto p-1">
      {files.map((file) => {
        const type = fileTypeOf(file.name);
        const thumbnail = file.preview !== null;
        const { Icon, tile } = ICONS[type];
        return (
          <li
            key={file.key}
            aria-busy={file.attachment === null && !file.failed}
            data-state={file.failed ? "failed" : file.attachment === null ? "attaching" : "attached"}
            data-file-type={type}
            className={cn(
              "relative size-20 shrink-0 overflow-hidden rounded-xl border bg-background",
              file.failed ? "border-destructive" : "border-border",
            )}
          >
            {thumbnail ? (
              <img
                src={file.preview ?? undefined}
                alt={file.name}
                title={file.name}
                className="size-full object-cover"
              />
            ) : (
              <div title={file.name} className="flex size-full flex-col justify-between p-2">
                <span
                  data-slot="file-icon"
                  data-file-type={type}
                  className={cn("flex size-7 items-center justify-center rounded-md", tile)}
                >
                  <Icon aria-hidden className="size-4" />
                </span>
                <span className="truncate text-xs leading-4 font-medium">{file.name}</span>
              </div>
            )}
            <Progress file={file} />
            <button
              type="button"
              aria-label={`Remove ${file.name}`}
              onClick={() => onRemove(file.key)}
              className={cn(
                "absolute top-1.5 right-1.5 flex size-5.5 items-center justify-center rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                thumbnail
                  ? "bg-background/85 text-foreground hover:bg-background"
                  : "bg-muted text-muted-foreground hover:text-foreground",
              )}
            >
              <X aria-hidden className="size-3.5" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
