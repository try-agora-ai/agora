import type { TalkAudienceResponse } from "@agora/contracts";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchTalkAudience, saveTalkAudience } from "@/lib/api.ts";
import { Notice } from "./notice.tsx";

type Props = {
  client: ApiClient;
  agentId: string;
  agentName: string;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
};

type Draft = { kind: TalkAudienceResponse["kind"]; userIds: string[]; groupIds: string[] };

const draftOf = (audience: TalkAudienceResponse): Draft => ({
  kind: audience.kind,
  userIds: audience.people.map((person) => person.id),
  groupIds: audience.groups.map((group) => group.id),
});

const toggled = (ids: string[], id: string) => (ids.includes(id) ? ids.filter((each) => each !== id) : [...ids, id]);

/**
 * ADR-0169: "Who can talk to this agent", on its page: who may open a conversation of the personal chat with it, the
 * whole workspace or the people and groups chosen. Read by whoever sees the agent; changed by who manages it, who
 * always talks to it. Inside a Room nothing of this applies.
 */
export function AgentTalkAudience({ client, agentId, agentName, failureText, onSignedOut }: Props) {
  const [audience, setAudience] = useState<TalkAudienceResponse | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  useReadRetry(
    useCallback((signal: AbortSignal) => fetchTalkAudience(client, agentId, signal), [client, agentId]),
    (result, current) => {
      if (!current()) return;
      if (result.ok) {
        setAudience(result.value);
        setReadError(null);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setReadError(failureText(result.failure));
    },
  );

  async function save(chosen: Draft) {
    setSaving(true);
    setSaveError(null);
    const result = await saveTalkAudience(client, agentId, {
      kind: chosen.kind,
      userIds: chosen.kind === "chosen" ? chosen.userIds : [],
      groupIds: chosen.kind === "chosen" ? chosen.groupIds : [],
    });
    setSaving(false);
    if (result.ok) {
      setAudience(result.value);
      setDraft(null);
    } else if (result.failure === "unauthenticated") onSignedOut();
    else setSaveError(result.failure === "refused" ? result.message : failureText(result.failure));
  }

  if (readError !== null) return <Notice>{readError}</Notice>;
  if (audience === null) return null;
  const named = [
    ...audience.people.map((person) => person.name ?? "Former member"),
    ...audience.groups.map((group) => group.name),
  ];
  const summary =
    audience.kind === "workspace"
      ? `Everyone in the workspace can talk to ${agentName}.`
      : named.length > 0
        ? named.join(", ")
        : `Only who manages ${agentName}.`;

  if (draft === null || audience.choices === null)
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="text-sm">{summary}</p>
        {audience.canChange && (
          <Button type="button" variant="outline" size="sm" onClick={() => setDraft(draftOf(audience))}>
            Change
          </Button>
        )}
      </div>
    );

  const { choices } = audience;
  const option = (kind: Draft["kind"], label: string) => (
    <label className="flex cursor-pointer items-center gap-2 text-sm">
      <input
        type="radio"
        name={`talk-audience-${agentId}`}
        checked={draft.kind === kind}
        onChange={() => setDraft({ ...draft, kind })}
        disabled={saving}
      />
      {label}
    </label>
  );
  const pick = (items: Array<{ id: string; name: string }>, key: "userIds" | "groupIds", legend: string) =>
    items.length > 0 && (
      <fieldset className="flex flex-col gap-1.5">
        <legend className="pb-1 text-13 text-muted-foreground">{legend}</legend>
        {items.map((item) => (
          <label key={item.id} className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={draft[key].includes(item.id)}
              onChange={() => setDraft({ ...draft, [key]: toggled(draft[key], item.id) })}
              disabled={saving}
            />
            {item.name}
          </label>
        ))}
      </fieldset>
    );
  return (
    <div className="flex flex-col gap-3">
      <fieldset className="flex flex-col gap-1.5">
        <legend className="sr-only">{`Who can talk to ${agentName}`}</legend>
        {option("workspace", "Everyone in the workspace")}
        {option("chosen", "Chosen people and groups")}
      </fieldset>
      {draft.kind === "chosen" && (
        <div className="flex flex-col gap-3 pl-6">
          <p className="text-13 text-muted-foreground">{`Who manages ${agentName} can always talk to it.`}</p>
          {pick(choices.people, "userIds", "People")}
          {pick(choices.groups, "groupIds", "Groups")}
        </div>
      )}
      {saveError !== null && <Notice>{saveError}</Notice>}
      <div className="flex gap-2">
        <Button type="button" size="sm" disabled={saving} onClick={() => void save(draft)}>
          Save
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => setDraft(null)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
