import { Upload } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { type ApiClient, type ApiFailure, uploadCollectionFile } from "@/lib/api.ts";
import { sizeText } from "@/lib/connections.ts";
import { ACCEPT, refusalOf, TYPES_TEXT } from "@/lib/library-files.ts";
import { Notice } from "./notice.tsx";

type Props = {
  client: ApiClient;
  collectionId: string;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** A file joined the Collection: the page reads it again. */
  onUploaded: () => Promise<void>;
};

/** Why the API did not take the file, by the code of its refusal (ADR-0011). */
function refusedText(file: File, code: string): string {
  switch (code) {
    case "payload_too_large":
      return `${file.name} is ${sizeText(file.size)}, so it wasn't uploaded. Files can be up to 50 MB.`;
    case "file_type_not_supported":
      return `${file.name} wasn't uploaded: its type or its text isn't supported. Upload ${TYPES_TEXT} files.`;
    case "forbidden":
      return `${file.name} wasn't uploaded: you no longer maintain this Collection.`;
    case "not_found":
      return `${file.name} wasn't uploaded: this Collection is no longer available to you.`;
    case "storage_limit_reached":
      return `${file.name} wasn't uploaded: this workspace reached its plan's storage limit. Remove files or upgrade the plan.`;
    default:
      return `${file.name} wasn't uploaded: the Library didn't answer. Try again in a few minutes.`;
  }
}

/**
 * #911 (ADR-0101): an Owner or maintainer sends files straight to the Collection, from its Content. Files are refused
 * here before they travel, as in Library → Files; the content of Connections stays chosen by the Owners.
 */
export function CollectionUpload({ client, collectionId, failureText, onSignedOut, onUploaded }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState<string | null>(null);
  // Each refusal has an id of its own, as two files can be refused with the same words.
  const [refusals, setRefusals] = useState<Array<{ id: string; why: string }>>([]);

  async function send(picked: File[]) {
    setRefusals(
      picked.flatMap((file) => {
        const why = refusalOf(file);
        return why === null ? [] : [{ id: crypto.randomUUID(), why }];
      }),
    );
    for (const file of picked.filter((each) => refusalOf(each) === null)) {
      setSending(file.name);
      const result = await uploadCollectionFile(client, collectionId, file);
      setSending(null);
      if (result.ok) {
        await onUploaded();
        continue;
      }
      if (result.failure === "unauthenticated") {
        onSignedOut();
        return;
      }
      const why =
        result.failure === "refused"
          ? refusedText(file, result.code)
          : `${file.name} wasn't uploaded: ${failureText(result.failure)}`;
      setRefusals((shown) => [...shown, { id: crypto.randomUUID(), why }]);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:gap-4">
        <p className="flex-1 text-sm leading-normal text-muted-foreground">
          {`Upload files for this Collection: ${TYPES_TEXT}, up to 50 MB each. Owners add content from Connections.`}
        </p>
        <input
          ref={input}
          type="file"
          multiple
          accept={ACCEPT}
          aria-label="Choose files to upload"
          className="sr-only"
          tabIndex={-1}
          onChange={(event) => {
            void send([...(event.target.files ?? [])]);
            // The same file picked again is a new upload.
            event.target.value = "";
          }}
        />
        <Button
          variant="outline"
          disabled={sending !== null}
          // Stryker disable next-line OptionalChaining: the input renders with the button, so the ref is set on any click
          onClick={() => input.current?.click()}
        >
          <Upload aria-hidden />
          Upload files
        </Button>
      </div>
      {sending !== null && (
        <p role="status" className="text-13 text-muted-foreground">
          {`Uploading ${sending}…`}
        </p>
      )}
      {refusals.map(({ id, why }) => (
        <Notice key={id}>{why}</Notice>
      ))}
    </div>
  );
}
