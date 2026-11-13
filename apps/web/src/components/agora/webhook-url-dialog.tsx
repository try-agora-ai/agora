import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { FormDialog } from "./form-dialog.tsx";
import { Notice } from "./notice.tsx";

type Props = {
  /** The API's path of the webhook, as `/hooks/routines/<token>`; null closes the dialog. */
  webhookPath: string | null;
  routineName: string;
  onClose: () => void;
};

/** The full address the web reaches the API at: the same origin, under /api. */
const webhookUrlOf = (webhookPath: string) => `${window.location.origin}/api${webhookPath}`;

/** ADR-0123: a Routine's secret webhook URL, shown once, after creating it or asking for a new one. */
export function WebhookUrlDialog({ webhookPath, routineName, onClose }: Props) {
  const [copied, setCopied] = useState<"url" | "curl" | "failed" | null>(null);
  const url = webhookPath === null ? "" : webhookUrlOf(webhookPath);
  const curl = `curl -X POST '${url}' -H 'Content-Type: application/json' -H 'Idempotency-Key: event-123' -d '{"event":"deploy.failed","service":"api"}'`;

  async function copy(what: "url" | "curl") {
    try {
      await navigator.clipboard.writeText(what === "url" ? url : curl);
      setCopied(what);
    } catch {
      setCopied("failed");
    }
  }

  return (
    <FormDialog
      open={webhookPath !== null}
      onClose={onClose}
      title="Webhook URL"
      description={`Calls to this URL run ${routineName}.`}
      submitLabel="Close"
      submittingText=""
      onSubmit={onClose}
      submitting={false}
      submitError={null}
      closeOnly
      size="medium"
    >
      <div className="flex flex-col gap-3 px-0.5 pb-1">
        <Notice variant="info" label="Shown once">
          Copy it now: it won't be shown again. Anyone with it can run this Routine, so keep it secret.
        </Notice>
        <div className="flex items-center gap-2">
          <code
            data-testid="webhook-url"
            className="min-w-0 flex-1 rounded-md bg-muted px-3 py-2 text-xs break-all select-all"
          >
            {url}
          </code>
          <Button type="button" variant="outline" size="sm" onClick={() => void copy("url")}>
            {copied === "url" ? <Check aria-hidden /> : <Copy aria-hidden />}
            {copied === "url" ? "Copied" : "Copy URL"}
          </Button>
        </div>
        <p className="text-13 leading-5 text-muted-foreground">
          Send a POST with any body; the agent gets it with the instructions. The same Idempotency-Key runs once.
        </p>
        <div className="flex items-start gap-2">
          <pre className="min-w-0 flex-1 overflow-x-auto rounded-md bg-muted px-3 py-2 text-xs whitespace-pre-wrap break-all">
            {curl}
          </pre>
          <Button type="button" variant="outline" size="sm" onClick={() => void copy("curl")}>
            {copied === "curl" ? <Check aria-hidden /> : <Copy aria-hidden />}
            {copied === "curl" ? "Copied" : "Copy"}
          </Button>
        </div>
        <span role="status" className="sr-only">
          {copied === "failed" ? "Could not copy. Select the text and copy it." : copied ? "Copied" : ""}
        </span>
      </div>
    </FormDialog>
  );
}
