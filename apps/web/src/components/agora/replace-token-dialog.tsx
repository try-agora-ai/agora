import { useState } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { type ApiClient, type ApiFailure, replaceToolToken } from "@/lib/api.ts";
import { markOf, serverRefusalOf, type Tool, tokenNameOf, unavailableText } from "@/lib/tools.ts";
import { cn } from "@/lib/utils.ts";
import { FormDialog } from "./form-dialog.tsx";

type Props = {
  client: ApiClient;
  tool: Tool;
  /**
   * "Replace token", or "Update list", which is the same call (ADR-0063): the API never reads the token it keeps, so the
   * operations are read again only with a token sent, the same or a new one.
   */
  mode: "replace" | "update";
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onClose: () => void;
  /** The server took the token: the Tool as the API kept it, with its operations read again. */
  onReplaced: (tool: Tool) => void;
};

const FIELD_CLASS = "h-10 px-3 text-sm leading-normal aria-invalid:ring-0 md:text-sm";

/**
 * "Replace token" of `page.pen` (design/379-tools), on Overlay / Dialog (Kind=Form, Size=Small), and "Update list" on the
 * same form. The API checks the token with the server and reads its operations again; the old one stays until the new
 * one works, and a refused one is taken out of the field (decision 4).
 */
export function ReplaceTokenDialog({ client, tool, mode, failureText, onSignedOut, onClose, onReplaced }: Props) {
  const [token, setToken] = useState("");
  const [account, setAccount] = useState(tool.account.name);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const tokenName = tokenNameOf(tool.serverUrl);
  const kept = markOf(tool.serverUrl) === "linear" ? "key" : "token";
  const title = mode === "replace" ? "Replace token" : "Update list";

  async function submit() {
    if (token.trim() === "") {
      setTokenError(`Paste the ${tokenName}.`);
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    const accountName = account.trim();
    const result = await replaceToolToken(client, tool.id, {
      token: token.trim(),
      ...(accountName === "" || accountName === tool.account.name ? {} : { accountName }),
    });
    setSubmitting(false);
    if (result.ok) {
      setToken("");
      onReplaced(result.value);
      return;
    }
    if (result.failure === "unauthenticated") return onSignedOut();
    if (result.failure !== "refused") return setSubmitError(failureText(result.failure));
    switch (serverRefusalOf(result.code)) {
      case "token":
        setToken("");
        setTokenError(
          `${tool.name} refused this ${tokenName}${tool.needsReconnecting ? " too" : ""}, so the old one stays. Check that you copied all of it.`,
        );
        return;
      case "unavailable":
        setSubmitError(unavailableText(tool.serverUrl));
        return;
      default:
        setSubmitError(result.message);
    }
  }

  return (
    <FormDialog
      open
      onClose={onClose}
      title={title}
      description={
        mode === "replace"
          ? `Paste a new ${tokenName} of the dedicated account. Agora checks it with ${tool.name} and reads its operations again; the old ${kept} stays until the new one works.`
          : `Agora never shows the ${tokenName} it keeps, so paste it again to ask ${tool.name} for its operations. A new one of the dedicated account works too.`
      }
      submitLabel={title}
      submittingText={`Checking the ${tokenName} and asking ${tool.name} for its operations…`}
      onSubmit={submit}
      submitting={submitting}
      dirty={token !== "" || account !== tool.account.name}
      submitError={submitError}
    >
      <div className="flex flex-col gap-4">
        <Field className="gap-2">
          <FieldLabel htmlFor="tool-token" className="text-13 leading-5 font-medium">
            {tokenName === "API key" ? "API key" : "Token"}
          </FieldLabel>
          <Input
            id="tool-token"
            type="password"
            value={token}
            readOnly={submitting}
            onChange={(event) => {
              setToken(event.target.value);
              setTokenError(null);
            }}
            placeholder={`Paste the ${tokenName}`}
            aria-invalid={tokenError !== null}
            aria-describedby="tool-token-hint"
            autoComplete="off"
            spellCheck={false}
            className={FIELD_CLASS}
          />
          <FieldDescription
            id="tool-token-hint"
            role={tokenError === null ? undefined : "alert"}
            className={cn("text-xs leading-normal", tokenError !== null && "text-destructive")}
          >
            {tokenError ?? "Agora keeps it in its vault and never shows it again."}
          </FieldDescription>
        </Field>
        <Field className="gap-2">
          <FieldLabel htmlFor="tool-account" className="text-13 leading-5 font-medium">
            Account
          </FieldLabel>
          <Input
            id="tool-account"
            value={account}
            readOnly={submitting}
            onChange={(event) => setAccount(event.target.value)}
            aria-describedby="tool-account-hint"
            autoComplete="off"
            className={FIELD_CLASS}
          />
          <FieldDescription id="tool-account-hint" className="text-xs leading-normal">
            {`Change it if the new ${kept} is of another account.`}
          </FieldDescription>
        </Field>
      </div>
    </FormDialog>
  );
}
