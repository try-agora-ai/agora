import { FileUp, Upload } from "lucide-react";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { ACCEPT, TYPES_TEXT } from "@/lib/library-files.ts";
import { cn } from "@/lib/utils.ts";

type Props = {
  /** pen.dev: State=Default|Dragging. Dragging: files are held over the page. */
  state: "default" | "dragging";
  /** How many files are held, while dragging. */
  dragged: number;
  /** The files picked with "Upload files". */
  onFiles: (files: File[]) => void;
};

/**
 * pen.dev: Library / Drop zone (State=Default|Dragging), design/240-library-connections. Where files are dropped or
 * picked in Files; the hint says the types and the limit before anything is sent (decision 5). The page takes the drop.
 */
export function DropZone({ state, dragged, onFiles }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const dragging = state === "dragging";
  const Icon = dragging ? FileUp : Upload;
  return (
    <section
      aria-label="Drop zone"
      className={cn(
        "flex h-44 flex-col items-center justify-center gap-3 rounded-lg",
        dragging ? "border-2 border-ring bg-accent" : "border border-border bg-muted",
      )}
    >
      <Icon aria-hidden className={cn("size-6", dragging ? "text-accent-foreground" : "text-muted-foreground")} />
      <p className="text-sm leading-normal font-semibold">
        {dragging
          ? `Drop to upload ${dragged === 1 ? "1 file" : `${dragged} files`}`
          : "Drag files here, or upload them"}
      </p>
      <p className="text-13 leading-5 text-muted-foreground">{TYPES_TEXT}, up to 50 MB each.</p>
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPT}
        aria-label="Choose files to upload"
        className="sr-only"
        tabIndex={-1}
        onChange={(event) => {
          onFiles([...(event.target.files ?? [])]);
          // The same file picked again is a new upload.
          event.target.value = "";
        }}
      />
      {!dragging && (
        <Button variant="outline" onClick={() => input.current?.click()}>
          <Upload aria-hidden />
          Upload files
        </Button>
      )}
    </section>
  );
}
