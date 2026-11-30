import type { ConversationSummary, MeResponse } from "@agora/contracts";
import { Sparkles } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  type ApiClient,
  type ApiFailure,
  createConversation,
  type MessageParts,
  renameConversation,
  rewriteDraft,
  startAgentConversation,
  uploadAttachment,
} from "@/lib/api.ts";
import { conversationTitleOf } from "@/lib/conversation-title.ts";
import { Composer, type ComposerHandle } from "./composer.tsx";

type Props = {
  client: ApiClient;
  user: MeResponse["user"];
  /** The connection band, above the page. */
  banner?: ReactNode;
  /** #848: a suggestion to edit or send; opening never sends it. */
  asking?: string | undefined;
  /** ADR-0169: the agent of the catalog the conversation starts with, who answers in place of Metis. */
  agent?: { id: string; name: string } | undefined;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** "Create your first agent", while the workspace has none (#647). */
  firstAgent?: ReactNode;
  /** Launch pack (ADR-0121): "Get started", the first-run checklist of a new workspace's Owner. */
  checklist?: ReactNode;
  /** The first message started a conversation: it opens, and what was written goes there, in order. */
  onStarted: (conversation: ConversationSummary, messages: FirstMessage[]) => void;
};

export type FirstMessage = { text: string; parts: MessageParts };

/**
 * Fixed questions Metis can answer today, with no Tool nor Collection of its own (P2). The last leads to the agent
 * journey (#848).
 */
const SUGGESTIONS = [
  "Explain how Rooms and agents work together",
  "What can I do with Collections and Skills?",
  "Help me write a clear brief for my team",
  "Help me plan an agent for a task I keep repeating",
];

const FAILED_TO_START = "Couldn't start the conversation. Try again.";

/**
 * ADR-0086, #801: the home of the personal chat, as the Dust's capture 03: the welcome, the Room's composer and fixed
 * first questions. The first message creates the conversation, titled by it. A file or "Write with AI" needs one sooner,
 * since both act on a Room's id; that one has no title until the message goes. Nothing written is lost: what is sent
 * while the conversation is being created waits for it and goes after the first; a failure gives it all back.
 */
export function ConversationHome({
  client,
  user,
  banner,
  asking,
  agent,
  failureText,
  firstAgent,
  checklist,
  onSignedOut,
  onStarted,
}: Props) {
  const composer = useRef<ComposerHandle>(null);
  useEffect(() => {
    // Stryker disable next-line OptionalChaining: the effect runs after the mounted Composer attaches its imperative handle.
    if (asking) composer.current?.fill(asking);
  }, [asking]);
  const started = useRef<ReturnType<typeof createConversation> | null>(null);
  const [back, setBack] = useState<{ text: string } | null>(null);
  useEffect(() => {
    // Stryker disable next-line OptionalChaining: an effect runs only while the home, and so its composer, is mounted.
    if (back) composer.current?.restore(back.text, FAILED_TO_START);
  }, [back]);
  // What was sent and has not gone yet; the first one is the one creating the conversation.
  const outgoing = useRef<FirstMessage[]>([]);
  const firstName = user.name.split(" ")[0] ?? user.name;

  /** The conversation of this home, created once; a failure leaves it to the next try. */
  function conversation(title?: string) {
    started.current ??= (
      agent ? startAgentConversation(client, agent.id, title) : createConversation(client, title)
    ).then((result) => {
      if (!result.ok) started.current = null;
      if (!result.ok && result.failure === "unauthenticated") onSignedOut();
      return result;
    });
    return started.current;
  }

  async function send(text: string, parts: MessageParts) {
    outgoing.current.push({ text, parts });
    if (outgoing.current.length > 1) return;
    const title = conversationTitleOf(text, parts.attachments?.map((file) => file.name)[0]);
    const already = started.current !== null;
    const result = await conversation(title);
    if (!result.ok) {
      const back = outgoing.current.splice(0);
      if (result.failure === "unauthenticated") return;
      // A file needs the conversation first, so what comes back here has none. Given back once the home renders again:
      // a home left meanwhile has no composer, and nothing to give back to.
      setBack({ text: back.map((message) => message.text).join("\n\n") });
      return;
    }
    let { title: shown } = result.value;
    if (already) {
      // Started by a file or a rewrite, before there was a message to name it. A failure here leaves it untitled, which
      // the person can rename: the message still goes.
      const renamed = await renameConversation(client, result.value.id, title);
      if (renamed.ok) shown = renamed.value.title;
    }
    onStarted({ ...result.value, title: shown }, outgoing.current.splice(0));
  }

  return (
    <div className="flex h-svh flex-col gap-5 px-4 pt-4 pb-5 sm:px-6">
      {banner}
      <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto py-4 [justify-content:safe_center]">
        <div className="flex w-full max-w-190 flex-col gap-6">
          <h1 className="text-center text-26 leading-normal font-semibold break-words">
            {`What are we working on, ${firstName}?`}
          </h1>
          <Composer
            ref={composer}
            compact
            autoFocus
            mentionable={false}
            placeholder={`Ask ${agent?.name ?? "Metis"}…`}
            roomName={agent?.name ?? "Metis"}
            // Stryker disable next-line ArrayDeclaration: a compact composer draws no typing row, so it never reads these.
            typingNames={[]}
            candidates={[]}
            onViewMembers={() => undefined}
            onDraftChange={() => undefined}
            onSend={(text, parts) => void send(text, parts)}
            onAttach={async (file) => {
              const created = await conversation();
              if (!created.ok) return { ok: false, message: "Try again in a moment." };
              const result = await uploadAttachment(client, created.value.id, file);
              if (result.ok) return { ok: true, attachment: result.value };
              if (result.failure === "refused") return { ok: false, message: result.message };
              if (result.failure === "unauthenticated") onSignedOut();
              return { ok: false, message: "Try again in a moment." };
            }}
            onRewrite={async (text, style) => {
              const created = await conversation();
              if (!created.ok) return { ok: false, message: FAILED_TO_START };
              const result = await rewriteDraft(client, created.value.id, text, style);
              if (result.ok) return { ok: true, text: result.value.text };
              if (result.failure === "refused") return { ok: false, message: result.message };
              if (result.failure !== "unauthenticated") return { ok: false, message: failureText(result.failure) };
              onSignedOut();
              return { ok: false, message: failureText("unexpected") };
            }}
          />
          {agent && (
            <p className="text-center text-13 text-muted-foreground">{`Only you can read your conversation with ${agent.name}.`}</p>
          )}
          <ul hidden={agent !== undefined} aria-label="Suggested questions" className="flex flex-col gap-1">
            {SUGGESTIONS.map((suggestion) => (
              <li key={suggestion}>
                <Button
                  variant="ghost"
                  // Stryker disable next-line OptionalChaining: the button is drawn with the composer, so its handle is there.
                  onClick={() => composer.current?.fill(suggestion)}
                  className="h-auto min-h-9 w-full justify-start gap-3 py-2 text-left text-13 font-normal whitespace-normal text-muted-foreground hover:text-foreground"
                >
                  <Sparkles aria-hidden data-icon="inline-start" />
                  {suggestion}
                </Button>
              </li>
            ))}
          </ul>
          {firstAgent}
          {checklist}
        </div>
      </div>
    </div>
  );
}
