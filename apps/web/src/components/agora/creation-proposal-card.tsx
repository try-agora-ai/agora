import type { RoomEvent, SkillResponse } from "@agora/contracts";
import { Check, X } from "lucide-react";
import { type MouseEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { type ApiClient, type ApiFailure, acceptProposal, declineProposal } from "@/lib/api.ts";
import { type ProposalEvent, type ProposalState, proposalAfter } from "@/lib/creation-proposals.ts";
import { skillPath } from "@/lib/route.ts";
import { Badge } from "./badge.tsx";
import { SkillEditor } from "./skill-editor.tsx";

type Props = {
  proposal: ProposalEvent;
  /** The conversation's log, where the proposal's one decision is. */
  events: RoomEvent[];
  conversationId: string;
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** To the item's page: where a creation leads, and the card's link afterwards. */
  onOpenItem: (item: { kind: "skill"; id: string }) => void;
  /** Reads the log again once decided. */
  refresh: () => Promise<boolean>;
};

const LOOK = {
  open: { label: "Not created", variant: "outline" },
  created: { label: "Created", variant: "secondary", icon: Check },
  declined: { label: "Declined", variant: "outline", icon: X },
} as const;

/**
 * Conversation / Creation proposal (#848, the ADR that amends ADR-0083; prototype states C3 to C6): what Metis proposes
 * to create. Nothing exists in the Library until a click here; Create and the editor's save are checked again by the
 * server and create once.
 */
export function CreationProposalCard({
  proposal,
  events,
  conversationId,
  client,
  failureText,
  onSignedOut,
  onOpenItem,
  refresh,
}: Props) {
  const { proposalId, proposal: item } = proposal.payload;
  const fromLog = proposalAfter(proposal, events);
  // What this card just decided, in case the log has not come yet, or cannot be read again.
  const [decided, setDecided] = useState<ProposalState | null>(null);
  // ADR-0098: the first decision is immutable; the local result and the log describe the same decision.
  const shown = decided ?? fromLog;
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  const created = (skill: SkillResponse) => {
    setDecided({ state: "created", item: { kind: "skill", id: skill.id, name: skill.name } });
    void refresh();
    onOpenItem({ kind: "skill", id: skill.id });
  };

  /** The one request at a time of Create or Decline; a refusal keeps the proposal open and says why. */
  async function decide(request: () => Promise<{ ok: true } | Parameters<typeof refused>[0]>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    const result = await request();
    if (!result.ok) refused(result);
    sending.current = false;
    setBusy(false);
  }

  function refused(result: Exclude<Awaited<ReturnType<typeof acceptProposal>>, { ok: true }>) {
    if (result.failure === "unauthenticated") return onSignedOut();
    setError(result.failure === "refused" ? result.message : failureText(result.failure));
    // Decided elsewhere, in another tab: the log says how.
    void refresh();
  }

  const create = () =>
    decide(async () => {
      const result = await acceptProposal(client, conversationId, proposalId);
      if (result.ok) created(result.value.skill);
      return result;
    });

  const decline = () =>
    decide(async () => {
      const result = await declineProposal(client, conversationId, proposalId);
      if (result.ok) {
        setDecided({ state: "declined" });
        await refresh();
      }
      return result;
    });

  const look = LOOK[shown.state];
  const rows: Array<[string, string]> = [
    ["Name", item.name],
    ["Description", item.description || "None"],
    ["When to use", item.whenToUse],
    ["Instructions", item.instructions],
    ["Tools", item.tools.map((tool) => tool.name).join(", ") || "None"],
  ];
  return (
    <section
      aria-labelledby={`proposal-${proposalId}`}
      className="flex flex-col overflow-hidden rounded-xl border border-border bg-background"
    >
      <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <h3 id={`proposal-${proposalId}`} className="text-sm leading-5 font-semibold">
          Skill proposal
        </h3>
        <Badge variant={look.variant} {...("icon" in look ? { icon: look.icon } : {})}>
          {look.label}
        </Badge>
      </header>
      <div className="flex flex-col gap-3 px-4 py-3">
        <dl className="grid grid-cols-[--spacing(24)_minmax(0,1fr)] gap-x-3 gap-y-2 text-13 leading-5">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="max-h-64 overflow-y-auto break-words whitespace-pre-wrap">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="text-xs leading-normal text-muted-foreground">
          A Skill describes how to work. It does not grant access to knowledge.
        </p>
        {error !== null && (
          <p role="alert" className="text-xs leading-normal text-destructive">
            {error}
          </p>
        )}
      </div>
      {shown.state === "open" && (
        <footer className="flex flex-wrap items-center gap-2 border-t border-border bg-muted/40 px-4 py-3">
          <Button type="button" onClick={() => void create()} disabled={busy}>
            Create
          </Button>
          <Button type="button" variant="outline" onClick={() => setEditing(true)} disabled={busy}>
            Edit
          </Button>
          <Button type="button" variant="outline" onClick={() => void decline()} disabled={busy}>
            Decline
          </Button>
        </footer>
      )}
      {shown.state === "created" && (
        <footer className="border-t border-border bg-muted/40 px-4 py-3 text-13 leading-5">
          <a
            href={skillPath(shown.item.id)}
            className="font-medium underline underline-offset-2"
            onClick={(event: MouseEvent) => {
              event.preventDefault();
              onOpenItem(shown.item);
            }}
          >
            Open {shown.item.name}
          </a>
        </footer>
      )}
      {editing && (
        <SkillEditor
          client={client}
          skill={null}
          withMetis={false}
          proposed={{
            draft: {
              name: item.name,
              description: item.description,
              whenToUse: item.whenToUse,
              instructions: item.instructions,
              toolIds: item.tools.map((tool) => tool.id),
            },
            save: async (body) => {
              const result = await acceptProposal(client, conversationId, proposalId, body);
              return result.ok ? { ok: true, value: result.value.skill } : result;
            },
          }}
          failureText={failureText}
          onSignedOut={onSignedOut}
          onClose={() => setEditing(false)}
          onSaved={(skill) => {
            setEditing(false);
            created(skill);
          }}
        />
      )}
    </section>
  );
}
