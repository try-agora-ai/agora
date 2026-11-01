import type { AgentAssistBody, AgentAssistResponse } from "@agora/contracts";
import { Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { type ApiClient, type ApiFailure, assistAgent } from "@/lib/api.ts";
import type { MentionTarget } from "@/lib/mentions.ts";
import { Composer, type ComposerHandle } from "./composer.tsx";

// #762, ADR-0083: Metis's tab of the agent's editor, as Dust's Sidekick (journeys/dust/06-builder-sidekick.jpg). Metis
// suggests; the person applies a suggestion to the form, or dismisses it, and only Review changes saves.

export type AgentSuggestion = AgentAssistResponse["suggestions"][number];

/** A suggestion as its card shows it: what it changes, or for the instructions the text before and after. */
export type SuggestionView = { label: string; detail: string } | { label: string; before: string; after: string };

/** A card; once applied, it keeps what it showed then, since the form now holds the suggestion. */
type Card = { key: string; suggestion: AgentSuggestion; applied: SuggestionView | null };
type Turn = { key: string; from: "person"; text: string } | { key: string; from: "metis"; text: string; cards: Card[] };

/** Metis's first message, written here: it calls no model (ADR-0083), as Dust's Sidekick opens. */
export const METIS_GREETING =
  "Not sure where to start? Tell me what this agent should do and I'll draft the instructions and pick its capabilities.";

const WAIT_TEXT = "Wait for Metis to answer.";

/**
 * The conversation of the tab, which lives as long as the editor: it is lost when the editor closes, and kept while the
 * person goes to Summary and back. Each question sends the agent as the form holds it now, and the conversation.
 */
export function useMetisConversation({
  client,
  draft,
  failureText,
  onSignedOut,
}: {
  client: ApiClient;
  /** The agent as the form holds it, read at each question. */
  draft: () => AgentAssistBody["draft"];
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(conversation: Turn[]) {
    setPending(true);
    setError(null);
    const result = await assistAgent(client, {
      draft: draft(),
      messages: conversation.map((turn) => ({ from: turn.from, text: turn.text })),
    });
    setPending(false);
    if (result.ok) {
      const cards = result.value.suggestions.map((suggestion) => ({
        key: crypto.randomUUID(),
        suggestion,
        applied: null,
      }));
      setTurns([...conversation, { key: crypto.randomUUID(), from: "metis", text: result.value.text, cards }]);
    } else if (result.failure === "unauthenticated") onSignedOut();
    else setError(result.failure === "refused" ? result.message : failureText(result.failure));
  }

  return {
    turns,
    pending,
    error,
    /** The person's question; Metis answers it once the API does. */
    ask(text: string) {
      const conversation: Turn[] = [...turns, { key: crypto.randomUUID(), from: "person", text }];
      setTurns(conversation);
      void send(conversation);
    },
    /** The last question again, after Metis could not answer it. */
    retry() {
      void send(turns);
    },
    /** A card applied (`applied`, what it showed) stays, marked; a card dismissed (`null`) leaves. */
    settle(key: string, applied: SuggestionView | null) {
      setTurns((current) =>
        current.map((turn) =>
          turn.from === "person"
            ? turn
            : {
                ...turn,
                cards: turn.cards.flatMap((card) =>
                  card.key !== key ? [card] : applied ? [{ ...card, applied }] : [],
                ),
              },
        ),
      );
    },
  };
}

export type MetisConversation = ReturnType<typeof useMetisConversation>;

/** Metis's name and mark, above each of its messages. */
function MetisName() {
  return (
    <p className="flex items-center gap-2 text-13 leading-5 font-medium">
      <span className="flex size-6 items-center justify-center rounded-full bg-primary text-primary-foreground">
        <Sparkles aria-hidden className="size-3.5" />
      </span>
      Metis
    </p>
  );
}

function SuggestionCard({
  card,
  view,
  onApply,
  onDismiss,
}: {
  card: Card;
  view: SuggestionView;
  onApply: () => void;
  onDismiss: () => void;
}) {
  return (
    <li aria-label={`Suggestion: ${view.label}`} className="flex flex-col gap-2 rounded-lg border border-border p-3">
      <p className="text-13 leading-5 font-medium">{view.label}</p>
      {"detail" in view ? (
        <p className="text-13 leading-5 break-words text-muted-foreground">{view.detail}</p>
      ) : (
        // Apply on the instructions shows what it replaces: the text before and after.
        <dl className="flex flex-col gap-2">
          <dt className="text-xs leading-normal text-muted-foreground">Before</dt>
          <dd className="max-h-40 overflow-y-auto rounded-md bg-muted/60 px-3 py-2 text-13 leading-5 break-words whitespace-pre-wrap">
            {view.before === "" ? "Not set" : view.before}
          </dd>
          <dt className="text-xs leading-normal text-muted-foreground">After</dt>
          <dd className="max-h-40 overflow-y-auto rounded-md bg-muted/60 px-3 py-2 text-13 leading-5 break-words whitespace-pre-wrap">
            {view.after}
          </dd>
        </dl>
      )}
      {card.applied !== null ? (
        <p role="status" className="text-xs leading-normal text-muted-foreground">
          Applied. Review changes to save it.
        </p>
      ) : (
        <div className="flex gap-2">
          <Button type="button" size="sm" onClick={onApply}>
            Apply
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={onDismiss}>
            Dismiss
          </Button>
        </div>
      )}
    </li>
  );
}

/**
 * The tab: Metis's first message, the conversation with its suggestions as cards to apply or dismiss, "Metis is
 * thinking…" while it answers, and the Room's composer, with no mention nor attachment. Closing the editor discards the
 * conversation, and the tab says so.
 */
export function MetisTab({
  conversation,
  viewOf,
  onApply,
}: {
  conversation: MetisConversation;
  /** What a suggestion changes in the form as it is now. */
  viewOf: (suggestion: AgentSuggestion) => SuggestionView;
  /** Puts the suggestion in the form; nothing is saved. */
  onApply: (suggestion: AgentSuggestion) => void;
}) {
  const composer = useRef<ComposerHandle>(null);
  const section = useRef<HTMLElement>(null);
  const { turns, pending, error } = conversation;
  // Opened, the tab is ready to write to Metis: after the editor gave its title the focus, as an effect runs after it.
  // On a narrow screen the panel is not shown; focusing what is not shown does nothing, and the title keeps it.
  useEffect(() => {
    section.current?.querySelector("textarea")?.focus();
  }, []);
  return (
    <section ref={section} aria-label="Metis" className="flex h-full flex-col gap-3 px-6 py-6">
      <ol aria-label="Conversation with Metis" className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto">
        <li className="flex flex-col gap-2">
          <MetisName />
          <p className="text-sm leading-normal">{METIS_GREETING}</p>
        </li>
        {turns.map((turn) =>
          turn.from === "person" ? (
            <li key={turn.key} className="max-w-[85%] self-end rounded-lg bg-muted px-3 py-2 text-sm leading-normal">
              {turn.text}
            </li>
          ) : (
            <li key={turn.key} className="flex flex-col gap-2">
              <MetisName />
              <p className="text-sm leading-normal whitespace-pre-wrap">{turn.text}</p>
              {turn.cards.length > 0 && (
                <ul aria-label="Suggestions" className="flex flex-col gap-2">
                  {turn.cards.map((card) => (
                    <SuggestionCard
                      key={card.key}
                      card={card}
                      view={card.applied ?? viewOf(card.suggestion)}
                      onApply={() => {
                        // What the card showed before the form takes the suggestion.
                        const shown = viewOf(card.suggestion);
                        onApply(card.suggestion);
                        conversation.settle(card.key, shown);
                      }}
                      onDismiss={() => conversation.settle(card.key, null)}
                    />
                  ))}
                </ul>
              )}
            </li>
          ),
        )}
        {pending && (
          <li role="status" className="text-13 leading-5 text-muted-foreground">
            Metis is thinking…
          </li>
        )}
      </ol>
      {error !== null && (
        <div className="flex items-center gap-2">
          <p role="alert" className="text-13 leading-5 text-destructive">
            {error}
          </p>
          <Button type="button" size="sm" variant="outline" onClick={conversation.retry}>
            Try again
          </Button>
        </div>
      )}
      <p className="text-xs leading-normal text-muted-foreground">
        Metis only suggests: nothing is saved until you review the changes. Closing the editor discards this
        conversation.
      </p>
      <Composer
        ref={composer}
        roomName="Metis"
        mentionable={false}
        onSend={(text) => {
          // One question at a time: the next waits for Metis's answer.
          if (pending) composer.current?.giveBack(text, WAIT_TEXT);
          else conversation.ask(text);
        }}
        // No one else writes here, and no one is mentioned.
        onDraftChange={() => undefined}
        typingNames={Array.of<string>()}
        candidates={Array.of<MentionTarget>()}
        onViewMembers={() => undefined}
      />
    </section>
  );
}
