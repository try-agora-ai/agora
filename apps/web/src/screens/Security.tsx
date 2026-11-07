import type { DomainResponse, MeResponse } from "@agora/contracts";
import { type FormEvent, type ReactNode, useCallback, useState } from "react";
import { LibraryHeading } from "@/components/agora/library-heading.tsx";
import { LibraryListContent } from "@/components/agora/library-list-content.tsx";
import { Notice } from "@/components/agora/notice.tsx";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, addDomain, fetchDomains, removeDomain, verifyDomain } from "@/lib/api.ts";

type Props = {
  client: ApiClient;
  workspace: NonNullable<MeResponse["workspace"]>;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

type Failed = { ok: false; failure: ApiFailure } | { ok: false; failure: "refused"; message: string };

/**
 * #997: Manage → Security, the company's email domains, each proved by a DNS TXT record (Dust's Admin → Security →
 * Domains as reference, ADR-0109). Only Owners reach it: Work decides by the session's role, and the API refuses the
 * rest. Each change shows what the API answered.
 */
export function Security({ client, workspace, failureText, onSignedOut, banner }: Props) {
  const [domains, setDomains] = useState<DomainResponse[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reading = useReadRetry(
    // Stryker disable next-line ArrayDeclaration: Work hands Security one client for its whole life; no test swaps it.
    useCallback((signal: AbortSignal) => fetchDomains(client, signal), [client]),
    (result) => {
      // The error shows only while nothing was read, so a read that succeeds needs not clear it.
      if (result.ok) setDomains(result.value.domains);
      else if (result.failure === "unauthenticated") onSignedOut();
      else setError(failureText(result.failure));
    },
  );

  /** What to say about a failed change; `null` when the session ended and the person is signed out instead. */
  const messageOf = (result: Failed): string | null => {
    if (result.failure === "unauthenticated") {
      onSignedOut();
      return null;
    }
    return result.failure === "refused" ? result.message : failureText(result.failure);
  };

  return (
    // #433: the top, the side and the width of Library's pages, as Governance.
    <div className="flex h-svh flex-col gap-6 overflow-y-auto px-[max(--spacing(7),calc((100%-(--spacing(230)))/2))] pt-12 pb-8">
      <LibraryHeading title="Security" description={`Verify the email domains of ${workspace.name}.`} />
      {banner}
      {domains === null ? (
        <LibraryListContent noun="domains" error={error} pending={reading.pending} onRetry={reading.retry} />
      ) : (
        <Domains client={client} read={domains} messageOf={messageOf} />
      )}
    </div>
  );
}

/** The domains once read, with the form that adds one; from here on, each change shows what the API answered. */
function Domains({
  client,
  read,
  messageOf,
}: {
  client: ApiClient;
  read: DomainResponse[];
  messageOf: (result: Failed) => string | null;
}) {
  const [domains, setDomains] = useState(read);
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  async function add(event: FormEvent) {
    event.preventDefault();
    setAdding(true);
    setAddError(null);
    const result = await addDomain(client, draft);
    setAdding(false);
    if (!result.ok) return setAddError(messageOf(result));
    setDomains((current) => [...current, result.value]);
    setDraft("");
  }

  const replace = (changed: DomainResponse) =>
    setDomains((current) => current.map((domain) => (domain.id === changed.id ? changed : domain)));
  const drop = (domainId: string) => setDomains((current) => current.filter((domain) => domain.id !== domainId));

  return (
    <section aria-labelledby="security-domains" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 id="security-domains" className="text-base leading-6 font-semibold">
          Domains
        </h2>
        <p className="text-13 leading-normal text-muted-foreground">
          Prove your company owns a domain by adding a TXT record to its DNS. A verified domain belongs to this
          workspace only.
        </p>
      </div>
      <form aria-label="Add a domain" onSubmit={(event) => void add(event)} className="flex flex-col gap-2">
        <Label htmlFor="security-domain">Domain</Label>
        <div className="flex gap-2">
          <Input
            id="security-domain"
            value={draft}
            placeholder="acme.com"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setDraft(event.target.value)}
            className="max-w-80"
          />
          <Button type="submit" disabled={adding || draft.trim() === ""}>
            Add domain
          </Button>
        </div>
        {addError !== null && <Notice>{addError}</Notice>}
      </form>
      {domains.length === 0 ? (
        <p className="text-13 leading-normal text-muted-foreground">No domains yet.</p>
      ) : (
        <ul aria-label="Domains" className="flex flex-col divide-y divide-border rounded-lg border border-border">
          {domains.map((domain) => (
            <DomainRow
              key={domain.id}
              domain={domain}
              verify={() => verifyDomain(client, domain.id)}
              remove={() => removeDomain(client, domain.id)}
              messageOf={messageOf}
              onVerified={replace}
              onRemoved={() => drop(domain.id)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

type RowProps = {
  domain: DomainResponse;
  verify: () => Promise<{ ok: true; value: DomainResponse } | Failed>;
  remove: () => Promise<{ ok: true; value: null } | Failed>;
  messageOf: (result: Failed) => string | null;
  onVerified: (domain: DomainResponse) => void;
  onRemoved: () => void;
};

/** One domain: its state, and while pending, the TXT record to add and Verify. */
function DomainRow({ domain, verify, remove, messageOf, onVerified, onRemoved }: RowProps) {
  const [busy, setBusy] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);
  const recordId = `txt-${domain.id}`;

  async function run<T>(action: () => Promise<{ ok: true; value: T } | Failed>, done: (value: T) => void) {
    setBusy(true);
    setRowError(null);
    const result = await action();
    setBusy(false);
    if (result.ok) done(result.value);
    else setRowError(messageOf(result));
  }

  return (
    <li aria-label={domain.domain} className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm leading-normal font-medium">{domain.domain}</span>
        <Badge variant="secondary">{domain.status === "verified" ? "Verified" : "Pending"}</Badge>
        <div className="ml-auto flex gap-2">
          {domain.status === "pending" && (
            <Button
              size="sm"
              disabled={busy}
              aria-label={`Verify ${domain.domain}`}
              onClick={() => void run(verify, onVerified)}
            >
              Verify
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            aria-label={`Remove ${domain.domain}`}
            onClick={() => void run(remove, onRemoved)}
          >
            Remove
          </Button>
        </div>
      </div>
      {domain.status === "pending" && (
        <div className="flex flex-col gap-1.5">
          <p id={recordId} className="text-13 leading-normal text-muted-foreground">
            Add this TXT record to the DNS of {domain.domain}, then verify.
          </p>
          <Input
            aria-describedby={recordId}
            readOnly
            value={domain.txtRecord}
            aria-label={`TXT record for ${domain.domain}`}
            onFocus={(event) => event.currentTarget.select()}
            className="font-mono text-13"
          />
        </div>
      )}
      {rowError !== null && <Notice>{rowError}</Notice>}
    </li>
  );
}
