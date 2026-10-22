import type { LibraryFileListResponse, LibraryFileResponse } from "@agora/contracts";
import { ChevronLeft } from "lucide-react";
import { type DragEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SYNC_POLL_MS } from "@/hooks/use-connection-sync.ts";
import { type ApiClient, type ApiFailure, fetchLibraryFiles, uploadLibraryFile } from "@/lib/api.ts";
import { countText, sizeText } from "@/lib/connections.ts";
import { failureTextOf, refusalOf, TYPES_TEXT, uploadedText } from "@/lib/library-files.ts";
import { DocumentRow } from "./document-row.tsx";
import { DropZone } from "./drop-zone.tsx";
import { Notice } from "./notice.tsx";
import { ProviderMark } from "./provider-mark.tsx";

type Props = {
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onBack: () => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

type Files = LibraryFileListResponse["files"];

/** A file on its way to the API, shown first until it answers. */
type Upload = { key: number; name: string; size: number };

/** The icon of a type, from the file's kind or, on its way, its name. */
const kindOf = (kind: string | undefined) => (kind === "csv" ? "csv" : kind === "pptx" ? "pptx" : "text");
const extensionOf = (name: string) => /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase();

function rowOf(file: LibraryFileResponse, now: Date) {
  const meta = `${sizeText(file.sizeBytes)} · Uploaded ${uploadedText(new Date(file.createdAt), now)}`;
  const common = { name: file.name, meta, kind: kindOf(file.kind) } as const;
  switch (file.status) {
    case "queued":
      return <DocumentRow key={file.id} {...common} state="queued" detail="Waiting to be indexed" />;
    case "indexed":
      return <DocumentRow key={file.id} {...common} state="indexed" detail="Searchable" />;
    case "truncated":
      return (
        <DocumentRow
          key={file.id}
          {...common}
          state="cut"
          detail={
            file.textBytes === null
              ? "Over the text limit: only the start of its text is searchable."
              : `Over the text limit: only the first ${sizeText(file.textBytes)} of text is searchable.`
          }
        />
      );
    case "failed":
      return <DocumentRow key={file.id} {...common} state="failed" detail={failureTextOf(file)} />;
  }
}

/**
 * Library → Connections → Files (#257), as `files.pen` draws it (design/240-library-connections): the drop zone, the
 * files refused before they are sent (over 50 MB, a type the Library does not take), and each file with how its text
 * stands, read again while any waits to be indexed. Only an Owner reaches it; the API refuses anyone else.
 */
export function FilesPage({ client, failureText, onSignedOut, onBack, banner }: Props) {
  const [files, setFiles] = useState<Files | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [refusals, setRefusals] = useState<string[]>([]);
  const [dragged, setDragged] = useState<number | null>(null);
  const uploadKeys = useRef(0);
  // dragenter and dragleave fire for every child the files pass over: the page is left when they even out.
  const dragDepth = useRef(0);

  useEffect(() => {
    void reads;
    let current = true;
    void fetchLibraryFiles(client).then((result) => {
      if (!current) return;
      if (result.ok) {
        setFiles(result.value.files);
        setLoadError(null);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setLoadError(failureText(result.failure));
    });
    return () => {
      current = false;
    };
  }, [client, failureText, onSignedOut, reads]);

  // While a file waits to be indexed, or after a reading that failed, the list is read again (#257).
  const again = loadError !== null || (files?.some((file) => file.status === "queued") ?? false);
  useEffect(() => {
    if (!again) return;
    void reads;
    const timer = setTimeout(() => setReads((count) => count + 1), SYNC_POLL_MS);
    return () => clearTimeout(timer);
  }, [again, reads]);

  async function send(picked: File[]) {
    const refused = picked.flatMap((file) => {
      const why = refusalOf(file);
      return why === null ? [] : [why];
    });
    setRefusals(refused);
    for (const file of picked.filter((each) => refusalOf(each) === null)) {
      const upload = { key: ++uploadKeys.current, name: file.name, size: file.size };
      setUploads((shown) => [upload, ...shown]);
      const result = await uploadLibraryFile(client, file);
      setUploads((shown) => shown.filter((other) => other.key !== upload.key));
      if (result.ok) {
        setFiles((shown) => [result.value, ...(shown ?? []).filter((other) => other.id !== result.value.id)]);
        continue;
      }
      if (result.failure === "unauthenticated") {
        onSignedOut();
        return;
      }
      const why =
        result.failure !== "refused"
          ? `${file.name} wasn't uploaded: ${failureText(result.failure)}`
          : result.code === "payload_too_large"
            ? `${file.name} is ${sizeText(file.size)}, so it wasn't uploaded. Files can be up to 50 MB.`
            : result.code === "file_type_not_supported"
              ? `${file.name} wasn't uploaded: its type or its text isn't supported. Upload ${TYPES_TEXT} files.`
              : result.code === "forbidden"
                ? `${file.name} wasn't uploaded: only Owners upload files.`
                : `${file.name} wasn't uploaded: the Library didn't answer. Try again in a few minutes.`;
      setRefusals((shown) => [...shown, why]);
    }
  }

  const holdsFiles = (event: DragEvent) => event.dataTransfer?.types?.includes("Files") ?? false;
  const dragHandlers = {
    onDragEnter: (event: DragEvent) => {
      if (!holdsFiles(event)) return;
      event.preventDefault();
      dragDepth.current += 1;
      setDragged(event.dataTransfer.items?.length ?? 0);
    },
    onDragOver: (event: DragEvent) => {
      if (holdsFiles(event)) event.preventDefault();
    },
    onDragLeave: () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragged(null);
    },
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      dragDepth.current = 0;
      setDragged(null);
      void send([...(event.dataTransfer?.files ?? [])]);
    },
  };

  const now = new Date();
  const count = files?.length ?? 0;
  return (
    <div className="flex min-h-svh flex-col gap-5 px-7 pt-4 pb-5" {...dragHandlers}>
      <Button variant="link" onClick={onBack} className="h-auto self-start p-0 text-13 text-muted-foreground">
        <ChevronLeft aria-hidden />
        Connections
      </Button>
      <header className="flex items-center gap-4">
        <ProviderMark provider="files" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h1 className="truncate text-lg leading-normal font-semibold">Files</h1>
          <p className="text-13 leading-5 text-muted-foreground">
            {count === 0
              ? "Upload the documents agents should know. Only Owners upload."
              : count === 1
                ? "1 file"
                : `${countText(count)} files`}
          </p>
        </div>
      </header>
      {banner}
      {refusals.map((why) => (
        <Notice key={why}>{why}</Notice>
      ))}
      <DropZone state={dragged === null ? "default" : "dragging"} dragged={dragged ?? 0} onFiles={send} />
      {loadError !== null && files === null && (
        <p role="alert" className="text-13 leading-5 text-destructive">
          {loadError} Agora tries again in a few seconds.
        </p>
      )}
      {files === null && loadError === null && <Skeleton className="h-15" />}
      {files !== null && files.length === 0 && uploads.length === 0 && (
        <p className="text-center text-sm leading-normal text-muted-foreground">
          No files yet. What you upload is indexed for the Collections that include Files.
        </p>
      )}
      {(uploads.length > 0 || (files !== null && files.length > 0)) && (
        <ul aria-label="Files" className="flex flex-col rounded-lg border border-border p-1">
          {uploads.map((upload) => (
            <DocumentRow
              key={`upload-${upload.key}`}
              state="uploading"
              name={upload.name}
              meta={`${sizeText(upload.size)} · Uploaded just now`}
              detail={`Sending ${sizeText(upload.size)}…`}
              kind={kindOf(extensionOf(upload.name))}
            />
          ))}
          {files?.map((file) => rowOf(file, now))}
        </ul>
      )}
    </div>
  );
}
