import type { LibraryFileResponse, MeResponse } from "@agora/contracts";
import { ChevronLeft } from "lucide-react";
import { type DragEvent, type ReactNode, useCallback, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useReading } from "@/hooks/use-reading.ts";
import { type ApiClient, type ApiFailure, fetchLibraryFiles, removeLibraryFile, uploadLibraryFile } from "@/lib/api.ts";
import { countText, filesConnectedText, sizeText } from "@/lib/connections.ts";
import { failureTextOf, refusalOf, TYPES_TEXT, uploadedByText, uploadedText } from "@/lib/library-files.ts";
import { DocumentRow } from "./document-row.tsx";
import { DropZone } from "./drop-zone.tsx";
import { LibraryLoading } from "./library-list-content.tsx";
import { Notice } from "./notice.tsx";
import { ProviderMark } from "./provider-mark.tsx";
import { RemoveDialog, sourceOutcomeOf } from "./remove-dialog.tsx";

type Props = {
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onBack: () => void;
  /** Who is signed in: who sends the files uploaded here (#298). */
  user: MeResponse["user"];
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

/** A file on its way to the API, shown first until it answers, with the percent sent once the browser tells it. */
type Upload = { key: number; name: string; size: number; progress?: number };

/** The icon of a type, from the file's kind or, on its way, its name. */
const kindOf = (kind: string | undefined) => (kind === "csv" ? "csv" : kind === "pptx" ? "pptx" : "text");
const extensionOf = (name: string) => /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase();

function rowOf(file: LibraryFileResponse, now: Date, onRemove: () => void) {
  const meta = `${sizeText(file.sizeBytes)} · ${uploadedByText(file.uploadedBy)}${uploadedText(new Date(file.createdAt), now)}`;
  const common = { name: file.name, meta, kind: kindOf(file.kind), onRemove } as const;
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
export function FilesPage({ client, failureText, onSignedOut, onBack, user, banner }: Props) {
  const read = useCallback((signal: AbortSignal) => fetchLibraryFiles(client, signal), [client]);
  // While a file waits to be indexed, or after a reading that failed, the list is read again (#257).
  const { value, failure, change } = useReading(
    read,
    (shown, failed) => failed !== null || (shown?.files.some((file) => file.status === "queued") ?? false),
    onSignedOut,
  );
  const files = value?.files ?? null;
  const loadError = failure === null ? null : failureText(failure.failure);
  const [uploads, setUploads] = useState<Upload[]>([]);
  // #485: each refusal has an id of its own, as two files can be refused with the same words.
  const [refusals, setRefusals] = useState<Array<{ id: string; why: string }>>([]);
  // #652: the files not sent because the Library was down, which Try again sends again.
  const [unsent, setUnsent] = useState<File[]>([]);
  const [dragged, setDragged] = useState<number | null>(null);
  // #316: the file whose removal the Owner is asked to confirm.
  const [removing, setRemoving] = useState<LibraryFileResponse | null>(null);
  const uploadKeys = useRef(0);
  // dragenter and dragleave fire for every child the files pass over: the page is left when they even out.
  const dragDepth = useRef(0);

  async function send(picked: File[]) {
    const refused = picked.flatMap((file) => {
      const why = refusalOf(file);
      return why === null ? [] : [{ id: crypto.randomUUID(), why }];
    });
    setRefusals(refused);
    for (const file of picked.filter((each) => refusalOf(each) === null)) {
      const upload = { key: ++uploadKeys.current, name: file.name, size: file.size };
      setUploads((shown) => [upload, ...shown]);
      const result = await uploadLibraryFile(client, file, (sent, total) => {
        const progress = total === 0 ? 100 : Math.floor((sent / total) * 100);
        setUploads((shown) => shown.map((other) => (other.key === upload.key ? { ...other, progress } : other)));
      });
      setUploads((shown) => shown.filter((other) => other.key !== upload.key));
      if (result.ok) {
        change((shown) => ({
          connectedBy: shown?.connectedBy ?? result.value.uploadedBy,
          connectedAt: shown?.connectedAt ?? result.value.createdAt,
          files: [result.value, ...(shown?.files ?? []).filter((other) => other.id !== result.value.id)],
        }));
        continue;
      }
      if (result.failure === "unauthenticated") {
        onSignedOut();
        return;
      }
      if (
        result.failure === "library_unavailable" ||
        (result.failure === "refused" && result.code === "library_unavailable")
      ) {
        setUnsent((shown) => [...shown, file]);
        continue;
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
                : result.code === "storage_limit_reached"
                  ? `${file.name} wasn't uploaded: this workspace reached its plan's storage limit. Remove files or upgrade the plan.`
                  : `${file.name} wasn't uploaded: the Library didn't answer. Try again in a few minutes.`;
      setRefusals((shown) => [...shown, { id: crypto.randomUUID(), why }]);
    }
  }

  function sendAgain() {
    const again = unsent;
    setUnsent([]);
    void send(again);
  }

  async function remove(file: LibraryFileResponse) {
    const outcome = sourceOutcomeOf(await removeLibraryFile(client, file.id), failureText);
    if (outcome === null) onSignedOut();
    else if (outcome.kind === "removed") {
      change((shown) => ({
        connectedBy: shown?.connectedBy ?? null,
        connectedAt: shown?.connectedAt ?? null,
        files: (shown?.files ?? []).filter((other) => other.id !== file.id),
      }));
    }
    return outcome ?? { kind: "removed" as const };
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
      <Button
        variant="link"
        onClick={onBack}
        className="h-auto self-start p-0 text-13 text-muted-foreground max-md:ml-6"
      >
        <ChevronLeft aria-hidden />
        Connections
      </Button>
      <header className="flex items-center gap-4">
        <ProviderMark provider="files" size="catalog" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h1 className="truncate text-lg leading-normal font-semibold">Files</h1>
          <p className="text-13 leading-5 text-muted-foreground">
            {count === 0
              ? "Upload the documents agents should know. Only Owners upload."
              : [
                  value === null ? null : filesConnectedText(value),
                  count === 1 ? "1 file" : `${countText(count)} files`,
                ]
                  .filter((part) => part !== null)
                  .join(" · ")}
          </p>
        </div>
      </header>
      {banner}
      {refusals.map(({ id, why }) => (
        <Notice key={id}>{why}</Notice>
      ))}
      {unsent.length > 0 && (
        <Notice action={{ label: "Try again", onClick: sendAgain }}>
          {`${unsent.map((file) => file.name).join(", ")} ${unsent.length === 1 ? "wasn't" : "weren't"} uploaded: the Library is unavailable right now.`}
        </Notice>
      )}
      <DropZone state={dragged === null ? "default" : "dragging"} dragged={dragged ?? 0} onFiles={send} />
      {loadError !== null && files === null && (
        <p role="alert" className="text-13 leading-5 text-destructive">
          {loadError} Agora tries again in a few seconds.
        </p>
      )}
      {files === null && loadError === null && <LibraryLoading noun="files" />}
      {files !== null && files.length === 0 && uploads.length === 0 && (
        <p className="text-center text-sm leading-normal text-muted-foreground">
          No files yet. What you upload is indexed for the Collections that include Files.
        </p>
      )}
      {(uploads.length > 0 || (files !== null && files.length > 0)) && (
        <ul aria-label="Files" className="@container flex flex-col rounded-lg border border-border p-1">
          {uploads.map((upload) => (
            <DocumentRow
              key={`upload-${upload.key}`}
              state="uploading"
              name={upload.name}
              meta={`${sizeText(upload.size)} · ${uploadedByText({ name: user.name })}just now`}
              detail={
                upload.progress === undefined
                  ? `Sending ${sizeText(upload.size)}…`
                  : `${upload.progress}% of ${sizeText(upload.size)}`
              }
              kind={kindOf(extensionOf(upload.name))}
              progress={upload.progress}
            />
          ))}
          {files?.map((file) => rowOf(file, now, () => setRemoving(file)))}
        </ul>
      )}
      <RemoveDialog
        target="file"
        name={removing?.name ?? null}
        onClose={() => setRemoving(null)}
        onRemove={() => (removing === null ? Promise.resolve({ kind: "removed" as const }) : remove(removing))}
      />
    </div>
  );
}
