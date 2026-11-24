import type { AttachmentResponse } from "@agora/contracts";
import { Loader2, TriangleAlert, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils.ts";

/**
 * A file of the message being written: on its way to the Room until `attachment` is there. #1297: an image chosen
 * here has `preview`, the object URL of its thumbnail, released when it leaves the composer; `failed`, an image the
 * Room refused, which stays on sight, marked, until it is removed, and is not sent.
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

function RemoveButton({
  file,
  onRemove,
  className,
}: {
  file: DraftFile;
  onRemove: Props["onRemove"];
  className: string;
}) {
  return (
    <button type="button" aria-label={`Remove ${file.name}`} onClick={() => onRemove(file.key)} className={className}>
      <X aria-hidden className="size-3" />
    </button>
  );
}

/**
 * #709: the files of the message, as the prototype's chips; each one leaves it by its own button. #1297: an image is a
 * thumbnail of fixed size, cropped and not stretched, with what is happening to it over it: on its way, or refused.
 */
export function ComposerFiles({ files, onRemove }: Props) {
  if (files.length === 0) return null;
  return (
    <ul aria-label="Attachments" className="flex flex-wrap items-end gap-2">
      {files.map((file) =>
        file.preview !== null ? (
          <li
            key={file.key}
            aria-busy={file.attachment === null && !file.failed}
            data-state={file.failed ? "failed" : file.attachment === null ? "attaching" : "attached"}
            className="relative"
          >
            <div
              className={cn(
                "relative size-16 overflow-hidden rounded-lg border bg-muted",
                file.failed ? "border-destructive" : "border-border",
              )}
            >
              <img src={file.preview} alt={file.name} title={file.name} className="size-16 object-cover" />
              {file.attachment === null && !file.failed && (
                <span className="absolute inset-0 flex items-center justify-center bg-background/60">
                  <Loader2 aria-hidden data-slot="attaching" className="size-4 animate-spin" />
                </span>
              )}
              {file.failed && (
                <span className="absolute inset-0 flex flex-col items-center justify-center gap-0.5 bg-background/80 text-center text-11 leading-tight font-medium text-destructive">
                  <TriangleAlert aria-hidden className="size-4" />
                  Not attached
                </span>
              )}
            </div>
            <RemoveButton
              file={file}
              onRemove={onRemove}
              className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border border-border bg-background text-muted-foreground shadow-sm hover:text-foreground"
            />
          </li>
        ) : (
          <li key={file.key} aria-busy={file.attachment === null}>
            <Badge variant="secondary" className="max-w-full gap-1.5 break-all whitespace-normal">
              {file.attachment === null && (
                <Loader2 aria-hidden data-slot="attaching" className="size-3 animate-spin" />
              )}
              {file.name}
              <RemoveButton
                file={file}
                onRemove={onRemove}
                className="rounded-sm text-muted-foreground hover:text-foreground"
              />
            </Badge>
          </li>
        ),
      )}
    </ul>
  );
}
