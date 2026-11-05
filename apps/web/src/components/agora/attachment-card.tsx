import type { AttachmentResponse } from "@agora/contracts";
import { FileImage, FileSpreadsheet, FileText, Presentation } from "lucide-react";
import { useId, useState } from "react";
import { sizeText } from "@/lib/connections.ts";

const ICONS: Record<AttachmentResponse["kind"], typeof FileText> = {
  png: FileImage,
  jpg: FileImage,
  gif: FileImage,
  webp: FileImage,
  pdf: FileText,
  txt: FileText,
  md: FileText,
  docx: FileText,
  csv: FileSpreadsheet,
  xlsx: FileSpreadsheet,
  pptx: Presentation,
};

const IMAGES: ReadonlySet<AttachmentResponse["kind"]> = new Set(["png", "jpg", "gif", "webp"]);

export const isImage = (attachment: AttachmentResponse) => IMAGES.has(attachment.kind);

/**
 * #873: a message's file: an image as a thumbnail, anything else, or an image that does not load, as a card with its
 * type and size. Each opens in a new tab (#709). The thumbnail has a fixed box, so its load moves nothing.
 */
export function AttachmentCard({ attachment }: { attachment: AttachmentResponse & { href: string } }) {
  const { name, kind, sizeBytes, href } = attachment;
  const metaId = useId();
  const [broken, setBroken] = useState(false);
  if (isImage(attachment) && !broken) {
    return (
      <a href={href} target="_blank" rel="noreferrer" title={name} className="block max-w-full rounded-lg">
        <img
          src={href}
          alt={name}
          loading="lazy"
          onError={() => setBroken(true)}
          className="h-40 w-60 max-w-full rounded-lg border border-border object-cover"
        />
      </a>
    );
  }
  const Icon = ICONS[kind];
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      aria-label={name}
      aria-describedby={metaId}
      title={name}
      className="flex w-64 max-w-full items-center gap-3 rounded-lg border border-border bg-background p-2 pr-3 transition-colors hover:bg-accent motion-reduce:transition-none"
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
        <Icon aria-hidden="true" className="size-4.5" />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-13 leading-5 font-medium">{name}</span>
        <span id={metaId} className="truncate text-xs leading-4.5 text-muted-foreground">
          {kind.toUpperCase()} · {sizeText(sizeBytes)}
        </span>
      </span>
    </a>
  );
}
