import type { AttachmentResponse } from "@agora/contracts";
import { ArrowUp, AtSign, Mic, Paperclip } from "lucide-react";
import {
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type Ref,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { MessageParts } from "@/lib/api.ts";
import { ATTACHMENT_ACCEPT, attachmentProblem, isImageFile, MAX_ATTACHMENTS } from "@/lib/attachments.ts";
import { keepComposerDraft, readComposerDraft } from "@/lib/composer-draft.ts";
import { useDictation } from "@/lib/dictation.ts";
import {
  type Draft,
  draftFromMessage,
  editDraft,
  emptyDraft,
  filterCandidates,
  insertMention,
  type MentionTarget,
  mentionQuery,
  resolveTyped,
  serializeDraft,
} from "@/lib/mentions.ts";
import { cn } from "@/lib/utils.ts";
import { ComposerAction } from "./composer-action.tsx";
import { ComposerFiles, type DraftFile } from "./composer-files.tsx";
import { type ComposerRewrite, RewriteAction, RewriteNote, useDraftRewrite } from "./composer-rewrite.tsx";
import { Mention } from "./mention.tsx";
import { MentionList } from "./mention-list.tsx";
import { TypingLine } from "./typing-line.tsx";

/** #435: what the person can do about a refusal, at the end of its line: View Room agents. */
type RefusalAction = { label: string; onClick: () => void };

/** What the Room does with the composer from outside: give back a message the API refused, with its mentions. */
export type ComposerHandle = {
  giveBack: (
    text: string,
    message: string,
    mentionSpans?: MessageParts["mentionSpans"],
    action?: RefusalAction,
  ) => void;
  /** #801: what was sent and could not go comes back ahead of what the person is writing now, neither lost. */
  restore: (text: string, message: string) => void;
  /** #801: puts a text in the message, as a suggestion of the home does, ready to edit or send. */
  fill: (text: string) => void;
};

/** #709: sends a file to the Room, before the message that goes with it; `message` says why it was refused. */
export type ComposerAttach = (
  file: File,
) => Promise<{ ok: true; attachment: AttachmentResponse } | { ok: false; message: string }>;

type Props = {
  roomName: string;
  /** A message ready to send, already trimmed, with who it mentions and where (#17). */
  onSend: (text: string, mentions: MessageParts) => void;
  /** Every change of the text being written, including the empty composer after a send (#15). */
  onDraftChange: (text: string) => void;
  /** The names of who else is writing in the Room now (#15). */
  typingNames: string[];
  /** Who can be mentioned now: the Room's agents not archived, then its people (#17). */
  candidates: MentionTarget[];
  /** #649: the composer starts with this mention and a space, as "Try it in a Room" opens the Room. */
  initialMention?: MentionTarget;
  /** "Ask Atlas: …" from Work's search: the text after the mention, ready to edit or send. */
  initialText?: string | undefined;
  /** "View Room members", at the foot of the list. */
  onViewMembers: () => void;
  /** #709: without it, the composer offers no attachment. */
  onAttach?: ComposerAttach;
  /** #709: the files of a message the API gave back; each new list goes on the composer, unless it has files already. */
  filesBack?: AttachmentResponse[];
  /** #709: without it, the composer offers no "Write with AI". */
  onRewrite?: ComposerRewrite;
  /** #762: false where no one can be mentioned (the Metis tab): no list, no mention button. */
  mentionable?: boolean;
  /** #762: while set, sending keeps the message in the composer and says this (what was sent is still answered). */
  busy?: string | undefined;
  /** #801: what the empty message says, where it is not a Room's. */
  placeholder?: string;
  /** #801: takes the focus when it shows, where no one can be mentioned; a Room's composer always does (#108). */
  autoFocus?: boolean;
  /** #801: nobody else writes here (the home): no room kept above the box for who is typing. */
  compact?: boolean;
  /**
   * ADR-0122: the Room's agents at work now, by id. A message that mentions one goes into its run at the next step:
   * the composer says so, and offers "Stop and send" when `onStopAndSend` is given.
   */
  working?: Array<{ id: string; name: string }>;
  /** ADR-0122: stops the work of `agentIds` (ADR-0071), then sends the message as a fresh request. */
  onStopAndSend?: (agentIds: string[], text: string, mentions: MessageParts) => void;
  /** #1231: where this browser keeps the text being written; without it, nothing is kept. */
  draftKey?: string | undefined;
  ref?: Ref<ComposerHandle>;
};

// #1231: the draft is kept this long after the last change, not at every key; leaving the Room keeps it at once.
const KEEP_DRAFT_AFTER_MS = 300;

// The same limit as the API's; checked here too so the person learns it without losing the text.
const MAX_MESSAGE_LENGTH = 20_000;
// Founder's decision (#111): the counter shows from 95% of the limit.
const NEAR_LIMIT_LENGTH = 19_000;
const TOO_LONG_TEXT = "This message is too long. Shorten it to send.";
const ATTACHING_TEXT = "Wait for the files to finish attaching.";
const TOO_MANY_FILES_TEXT = `Attach at most ${MAX_ATTACHMENTS} files to a message.`;

/**
 * #709, founder's decision: a message of files only needs no text. #1295: with neither text nor a ready file there is
 * nothing to send, so the Send button is disabled and Enter does nothing, instead of an error.
 */
function hasSomethingToSend(text: string, files: readonly DraftFile[]): boolean {
  return text.trim() !== "" || files.some((file) => file.attachment !== null);
}

function refusalOf(text: string): string | null {
  if (text.trim().length > MAX_MESSAGE_LENGTH) return TOO_LONG_TEXT;
  return null;
}

/** A draft that is the mention alone, chosen as from the list, and a space after it. */
function draftMentioning(target: MentionTarget): Draft {
  const text = `@${target.name}`;
  return {
    text: `${text} `,
    mentions: [{ type: target.type, id: target.id, start: 0, end: text.length, origin: "list" }],
  };
}

/** The State of Room / Composer in the library; Refused is a message the API gave back, with its reason. */
function stateOf(text: string, refusal: string | null) {
  const length = text.trim().length;
  if (refusal === TOO_LONG_TEXT || length > MAX_MESSAGE_LENGTH) return "errorTooLong";
  if (refusal !== null) return "refused";
  if (length >= NEAR_LIMIT_LENGTH) return "nearLimit";
  return text === "" ? "empty" : "drafting";
}

/**
 * pen.dev: Room / Composer, State=Error too long, Near limit and Refused. The line above the composer:
 * what to fix, red, and the counter from 19,000 characters, red only over the limit.
 */
function composerNote(text: string, refusal: string | null) {
  const length = text.trim().length;
  const error = refusal ?? (length > MAX_MESSAGE_LENGTH ? TOO_LONG_TEXT : null);
  const counter =
    length >= NEAR_LIMIT_LENGTH
      ? `${length.toLocaleString("en-US")} / ${MAX_MESSAGE_LENGTH.toLocaleString("en-US")}`
      : null;
  if (error !== null) return { error, text: error, counter };
  if (counter !== null) return { error: null, text: "Messages can have up to 20,000 characters.", counter };
  return null;
}

/**
 * The text again, behind the textarea and in the same place, with each mention painted (#17): the textarea stays the
 * text the person edits, and this layer only shows which parts of it are mentions.
 */
function MentionHighlights({ draft, scrollTop }: { draft: Draft; scrollTop: number }) {
  const parts = [];
  let from = 0;
  for (const mention of draft.mentions) {
    parts.push(draft.text.slice(from, mention.start));
    parts.push(
      <Mention key={mention.start} kind={mention.type === "agent" ? "agent" : "person"} place="composer">
        {draft.text.slice(mention.start, mention.end)}
      </Mention>,
    );
    from = mention.end;
  }
  parts.push(draft.text.slice(from));
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 overflow-hidden text-base leading-normal break-words whitespace-pre-wrap text-transparent"
    >
      <div style={{ transform: `translateY(${-scrollTop}px)` }}>{parts}</div>
    </div>
  );
}

/** ADR-0122: the agents at work that `draft` mentions, each once, in the order they are mentioned. */
function steeredBy(draft: Draft, working: Array<{ id: string; name: string }>) {
  const found: Array<{ id: string; name: string }> = [];
  for (const mention of draft.mentions) {
    const agent = working.find((each) => mention.type === "agent" && each.id === mention.id);
    if (agent && !found.includes(agent)) found.push(agent);
  }
  return found;
}

/** ADR-0122: "Atlas will read this at the next step", "Atlas and Scout will read this at their next step". */
function steeredText(agents: Array<{ name: string }>): string {
  const names = agents.map((agent) => agent.name);
  const who = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${who} will read this at ${names.length === 1 ? "the" : "their"} next step`;
}

/**
 * pen.dev: Room / Composer (design/spike-pen/build-lib.mjs, ADR-0028). The message being written, what to fix in it, and the send button. Typing `@`, or
 * the mention button, opens the list of who can be mentioned; a name written whole by hand becomes a mention too.
 * Nothing runs before the message is sent: a mention is part of the draft until then.
 */
export function Composer({
  roomName,
  onSend,
  onDraftChange,
  typingNames,
  candidates,
  onViewMembers,
  initialMention,
  initialText,
  onAttach,
  filesBack,
  onRewrite,
  mentionable = true,
  busy,
  placeholder,
  autoFocus = mentionable,
  compact = false,
  working = [],
  onStopAndSend,
  draftKey,
  ref,
}: Props) {
  // #1231: what was written here before; a mention or text the Room opens with takes its place.
  const [kept] = useState(() =>
    draftKey === undefined || initialMention || initialText ? "" : readComposerDraft(draftKey),
  );
  const [draft, setDraft] = useState<Draft>(() => {
    if (kept !== "") return { ...emptyDraft, text: kept };
    if (!initialMention) return initialText ? { ...emptyDraft, text: initialText } : emptyDraft;
    const mentioning = draftMentioning(initialMention);
    return initialText ? { ...mentioning, text: `${mentioning.text}${initialText}` } : mentioning;
  });
  const [caret, setCaret] = useState(kept.length);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [refusalAction, setRefusalAction] = useState<RefusalAction | null>(null);
  // The `@` whose list the person closed with Esc; it opens again once the draft changes.
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const textarea = useRef<HTMLTextAreaElement>(null);
  // Where the caret goes after a change the composer made itself (a mention inserted or removed whole).
  // A kept draft comes back with the caret at its end (#1231).
  const moveCaret = useRef<number | null>(kept === "" ? null : kept.length);
  const note = composerNote(draft.text, refusal);
  // ADR-0122: the agents at work this draft mentions, a name written whole by hand included.
  const steered = steeredBy(resolveTyped(draft, candidates, { final: true }), working);
  const noteId = useId();
  const listId = useId();
  const dictation = useDictation();
  const [files, setFiles] = useState<DraftFile[]>([]);
  // The files as of the last change, for several files chosen, dropped or pasted before the next render.
  const filesNow = useRef<DraftFile[]>([]);
  const rewrite = useDraftRewrite();

  const query = mentionable ? mentionQuery(draft, caret) : null;
  const listOpen = query !== null && query.at !== dismissedAt;
  const shown = listOpen ? filterCandidates(candidates, query.query) : [];
  const hasAgents = candidates.some((candidate) => candidate.type === "agent");
  const activeIndex = Math.min(active, Math.max(shown.length - 1, 0));

  useImperativeHandle(
    ref,
    () => ({
      giveBack(text, message, mentionSpans = [], action) {
        setRefusal(message);
        setRefusalAction(action ?? null);
        // Give the message back, unless the person already started another one.
        setDraft((current) => (current.text === "" ? draftFromMessage(text, mentionSpans) : current));
      },
      restore(text, message) {
        setRefusal(message);
        setRefusalAction(null);
        setDraft((current) => ({ ...emptyDraft, text: current.text === "" ? text : `${text}\n\n${current.text}` }));
      },
      fill(text) {
        moveCaret.current = text.length;
        // The caret follows the selection the layout effect sets, as after any change the composer makes.
        setDraft({ ...emptyDraft, text });
        setRefusal(null);
        // Stryker disable next-line OptionalChaining: this handle exists only while the composer, with its textarea, is mounted.
        textarea.current?.focus();
      },
    }),
    [],
  );

  useEffect(() => {
    if (filesBack === undefined || filesNow.current.length > 0) return;
    const next = filesBack.map((attachment) => ({
      key: attachment.id,
      name: attachment.name,
      attachment,
      preview: null,
      failed: false,
    }));
    filesNow.current = next;
    setFiles(next);
  }, [filesBack]);

  // Founder's request (2026-11-13): Message grows with the draft, like ChatGPT's composer, up to the ceiling its
  // max-height sets; past it, the field scrolls. Measured from "auto" so a shorter draft shrinks it back, and without
  // the placeholder, which wraps on a narrow screen and would grow an empty composer. Its scroll is kept (the mention
  // highlights follow it), and nothing is written when the height did not change.
  const fitHeight = useCallback(() => {
    const field = textarea.current;
    if (!field) return;
    const { placeholder, scrollTop } = field;
    const before = field.style.height;
    field.placeholder = "";
    field.style.height = "auto";
    const height = `${field.scrollHeight}px`;
    field.style.height = height === before ? before : height;
    field.placeholder = placeholder;
    field.scrollTop = scrollTop;
  }, []);

  // The draft's text is what changes the height, not its length: a draft replaced by one as long but with more lines
  // (a paste over a selection) must grow too. An emptied draft takes the base height back at once.
  const draftText = draft.text;
  useLayoutEffect(() => {
    if (draftText !== "" || textarea.current?.style.height) fitHeight();
  }, [draftText, fitHeight]);

  // #1231: only a change is kept, a moment after it; an empty draft, as after sending, is forgotten. The text the
  // Room opened with is not a change, so it does not replace a draft kept there. Leaving the Room or the page keeps at
  // once what is pending.
  const keptText = useRef(draftText);
  const latestText = useRef(draftText);
  latestText.current = draftText;
  const keepChange = useCallback(() => {
    if (draftKey === undefined || latestText.current === keptText.current) return;
    keptText.current = latestText.current;
    keepComposerDraft(draftKey, latestText.current);
  }, [draftKey]);
  useEffect(() => {
    const timer = setTimeout(keepChange, KEEP_DRAFT_AFTER_MS);
    return () => clearTimeout(timer);
  }, [keepChange, draftText]);
  useEffect(() => {
    window.addEventListener("pagehide", keepChange);
    return () => {
      window.removeEventListener("pagehide", keepChange);
      keepChange();
    };
  }, [keepChange]);

  // Review of #1067: the same draft wraps differently when the field's width changes (a phone turned, a panel opened).
  useLayoutEffect(() => {
    const field = textarea.current;
    if (!field || typeof ResizeObserver === "undefined") return;
    // A change of its own height reports here too; fitHeight then measures the same and writes nothing.
    const observer = new ResizeObserver(() => fitHeight());
    observer.observe(field);
    return () => observer.disconnect();
  }, [fitHeight]);

  useLayoutEffect(() => {
    if (moveCaret.current === null || !textarea.current) return;
    textarea.current.setSelectionRange(moveCaret.current, moveCaret.current);
    moveCaret.current = null;
  });

  function change(next: Draft, at: number) {
    // #495: Esc closes the list only while the draft stays as it was. Moving the caret or the selection keeps it
    // closed; any change to the text opens it again, since no comparison of names tells a pasted one from one typed on.
    if (next.text !== draft.text) setDismissedAt(null);
    setDraft(next);
    setCaret(at);
    onDraftChange(next.text);
    // Founder's decision (#111): the warning goes away as soon as the person types.
    setRefusal(null);
    if (rewrite.current?.state === "failed") rewrite.clear();
  }

  /**
   * #709: the suggestion takes the draft's place, each name written whole in it a mention again, the last one too: the
   * text came whole, nobody is typing it on. Nothing is sent.
   */
  function replaceWith(text: string) {
    const resolved = resolveTyped(editDraft(draft, text).draft, candidates, { final: true });
    moveCaret.current = text.length;
    change(resolved, text.length);
    rewrite.clear();
    focusComposer();
  }

  function choose(target: MentionTarget) {
    if (!query) return;
    const inserted = insertMention(draft, query.at, caret, target);
    moveCaret.current = inserted.caret;
    change(inserted.draft, inserted.caret);
    setActive(0);
    focusComposer();
  }

  /** Back to the message, where the person writes on. */
  function focusComposer() {
    textarea.current?.focus();
  }

  function openMention() {
    const at = textarea.current?.selectionStart ?? draft.text.length;
    const before = draft.text.slice(0, at);
    // A space first, when the `@` would otherwise stick to a word and not open the list.
    const prefix = before === "" || /\s$/.test(before) ? "@" : " @";
    const edited = editDraft(draft, `${before}${prefix}${draft.text.slice(at)}`);
    moveCaret.current = edited.caret;
    setDismissedAt(null);
    change(edited.draft, edited.caret);
    textarea.current?.focus();
  }

  function dictate(start: NonNullable<typeof dictation.start>) {
    if (dictation.listening) {
      dictation.stop();
      return;
    }
    // What is heard goes in at the caret, between what was written before and after it, and grows as the person speaks.
    // Focus stays on the button, so the same key stops the dictation.
    const base = draft;
    const before = base.text.slice(0, caret);
    const after = base.text.slice(caret);
    start((heard) => {
      const words = heard.trim();
      const inserted =
        words === ""
          ? ""
          : `${before === "" || /\s$/.test(before) ? "" : " "}${words}${after === "" || /^\s/.test(after) ? "" : " "}`;
      const edited = editDraft(base, `${before}${inserted}${after}`);
      const end = caret + inserted.length;
      moveCaret.current = end;
      change(edited.draft, end);
    });
  }

  function updateFiles(next: DraftFile[]) {
    // #1297: a thumbnail that leaves the composer (removed, sent) gives its object URL back to the browser.
    for (const file of filesNow.current) {
      if (file.preview !== null && !next.some((each) => each.key === file.key)) URL.revokeObjectURL(file.preview);
    }
    filesNow.current = next;
    setFiles(next);
  }

  // #1297: and so do the thumbnails still there when the composer goes (the Room left, the message given up).
  useEffect(
    () => () => {
      for (const file of filesNow.current) if (file.preview !== null) URL.revokeObjectURL(file.preview);
    },
    [],
  );

  /** #709: each file goes to the Room at once, and shows as a chip until the message is sent or it is removed. */
  function attach(send: ComposerAttach, chosen: File[]) {
    for (const [index, file] of chosen.entries()) {
      if (filesNow.current.length >= MAX_ATTACHMENTS) {
        setRefusal(TOO_MANY_FILES_TEXT);
        return;
      }
      const problem = attachmentProblem(file);
      if (problem !== null) {
        setRefusal(`${file.name} was not attached. ${problem}`);
        continue;
      }
      const key = `${Date.now()}-${index}-${file.name}`;
      const preview = isImageFile(file.name) ? URL.createObjectURL(file) : null;
      updateFiles([...filesNow.current, { key, name: file.name, attachment: null, preview, failed: false }]);
      void send(file).then((result) => {
        const others = filesNow.current.filter((each) => each.key !== key);
        // Removed while it was on its way: it is not part of the message anymore.
        if (others.length === filesNow.current.length) return;
        if (!result.ok) {
          // #1297: a refused image stays, marked over its thumbnail, until the person removes it; it is not sent.
          updateFiles(
            preview === null
              ? others
              : filesNow.current.map((each) => (each.key === key ? { ...each, failed: true } : each)),
          );
          setRefusal(`${file.name} was not attached. ${result.message}`);
          return;
        }
        updateFiles(
          filesNow.current.map((each) => (each.key === key ? { ...each, attachment: result.attachment } : each)),
        );
      });
    }
  }

  function onDrop(event: DragEvent<HTMLFormElement>) {
    if (!onAttach || event.dataTransfer.files.length === 0) return;
    event.preventDefault();
    attach(onAttach, Array.from(event.dataTransfer.files));
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (!onAttach || event.clipboardData.files.length === 0) return;
    event.preventDefault();
    attach(onAttach, Array.from(event.clipboardData.files));
  }

  function submit(event?: FormEvent, stopFirst?: string[]) {
    event?.preventDefault();
    if (!hasSomethingToSend(draft.text, files)) return;
    const attachments: AttachmentResponse[] = [];
    for (const file of files) {
      if (file.failed) continue;
      if (file.attachment === null) {
        setRefusal(ATTACHING_TEXT);
        return;
      }
      attachments.push(file.attachment);
    }
    const refused = refusalOf(draft.text);
    setRefusal(refused);
    if (refused !== null) return;
    if (busy !== undefined) {
      setRefusal(busy);
      return;
    }
    // On sending, a name written whole at the very end counts too.
    const { text, mentions, mentionSpans } = serializeDraft(resolveTyped(draft, candidates, { final: true }));
    dictation.stop();
    rewrite.clear();
    change(emptyDraft, 0);
    setRefusal(null);
    updateFiles([]);
    const parts = { mentions, mentionSpans, ...(attachments.length > 0 && { attachments }) };
    if (stopFirst !== undefined && onStopAndSend) onStopAndSend(stopFirst, text, parts);
    else onSend(text, parts);
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (listOpen && query) {
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissedAt(query.at);
        textarea.current?.focus();
        return;
      }
      if (shown.length > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((activeIndex + step + shown.length) % shown.length);
        return;
      }
      const target = shown[activeIndex];
      if (target && (event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
        event.preventDefault();
        choose(target);
        return;
      }
    }
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  }

  return (
    <div
      data-state={stateOf(draft.text, refusal)}
      data-composer-area=""
      className="relative flex shrink-0 flex-col gap-2"
    >
      {/* ARIA 1.2 textbox does not support aria-expanded; status announces the popup without changing textarea semantics. */}
      {mentionable && (
        <p role="status" aria-label="Mention suggestions" className="sr-only">
          {listOpen ? "Mention suggestions open." : "Mention suggestions closed."}
        </p>
      )}
      {/* #1297: what to fix and what sending does take room only while they show; the conversation, kept at its end
          (#469), makes way for them, so no empty band is kept between it and the message box. */}
      <div className="flex shrink-0 flex-col justify-end gap-2 bg-background empty:hidden">
        {note === null && steered.length > 0 && (
          // ADR-0122: what sending does now, and the other way: stop the work and ask again.
          <div className="flex items-center justify-between gap-3 text-xs leading-normal">
            <p role="status" className="min-w-0 break-words text-muted-foreground">
              {steeredText(steered)}
            </p>
            {onStopAndSend && (
              <button
                type="button"
                onClick={() =>
                  submit(
                    undefined,
                    steered.map((agent) => agent.id),
                  )
                }
                className="shrink-0 font-medium text-primary hover:underline"
              >
                Stop and send
              </button>
            )}
          </div>
        )}
        {note !== null && (
          <div id={noteId} className="flex items-center justify-between gap-3 text-xs leading-normal">
            {note.error !== null ? (
              <p role="alert" className="min-w-0 font-medium break-words text-destructive">
                {note.error}
                {/* Only while the refusal it came with is the line shown. */}
                {refusalAction && note.error === refusal && (
                  <>
                    {" "}
                    <button
                      type="button"
                      onClick={refusalAction.onClick}
                      className="font-medium underline underline-offset-4 hover:no-underline"
                    >
                      {refusalAction.label}
                    </button>
                  </>
                )}
              </p>
            ) : (
              <p className="min-w-0 break-words text-muted-foreground">{note.text}</p>
            )}
            {note.counter !== null && (
              <p
                className={cn(
                  "shrink-0",
                  note.error !== null ? "font-medium text-destructive" : "text-muted-foreground",
                )}
              >
                {note.counter}
              </p>
            )}
          </div>
        )}
      </div>
      {dictation.start !== null && (
        <p role="status" aria-label="Dictation" className="text-xs leading-normal text-muted-foreground empty:hidden">
          {dictation.listening ? "Listening…" : dictation.problem}
          {dictation.firstUse && (
            <span> Dictation uses your browser's speech recognition: your browser processes the audio.</span>
          )}
        </p>
      )}
      <ComposerFiles
        files={files}
        onRemove={(key) => updateFiles(filesNow.current.filter((each) => each.key !== key))}
      />
      <RewriteNote rewrite={rewrite.current} onReplace={replaceWith} onDiscard={rewrite.clear} />
      <form
        // #471: the box the Room's shell holds in place while the Room is read.
        data-slot="composer"
        // #475: a move to the Room takes the focus to its first field, the message (#108).
        data-editor
        onSubmit={submit}
        onDragOver={(event) => onAttach && event.preventDefault()}
        onDrop={onDrop}
        className={cn(
          "relative flex min-h-28 shrink-0 flex-col gap-4 rounded-composer border border-border p-4 focus-within:border-ring focus-within:ring-1 focus-within:ring-ring",
          // #1297: the open list and the box are one piece: no corners on the side the list opens on, and no ring
          // around the box alone; the list's border takes the box's color.
          "has-[>[data-side=top]]:rounded-t-none has-[>[data-side=bottom]]:rounded-b-none has-[>[data-side]]:ring-0",
          note?.error &&
            "border-destructive ring-1 ring-destructive focus-within:border-destructive focus-within:ring-destructive",
        )}
      >
        {/* #1287: the list hangs from the message box itself, not from the feedback and files above it. */}
        {listOpen && (
          <MentionList
            id={listId}
            options={shown}
            activeIndex={activeIndex}
            hasAgents={hasAgents}
            onChoose={choose}
            onViewMembers={onViewMembers}
            onKeyDown={onKeyDown}
          />
        )}
        <div className="relative min-h-0 flex-1">
          <MentionHighlights draft={draft} scrollTop={scrollTop} />
          <Textarea
            ref={textarea}
            aria-label="Message"
            aria-autocomplete={mentionable ? "list" : undefined}
            aria-haspopup={mentionable ? "listbox" : undefined}
            placeholder={placeholder ?? `Message ${roomName}…`}
            value={draft.text}
            onChange={(event) => {
              // Typing takes the text back from the dictation, which would otherwise write over it.
              dictation.stop();
              const edited = editDraft(draft, event.target.value);
              const resolved = resolveTyped(edited.draft, candidates, { final: false });
              // A chosen mention removed whole changes more than the browser did: the caret follows the composer.
              if (edited.draft.text !== event.target.value) moveCaret.current = edited.caret;
              change(resolved, edited.draft.text === event.target.value ? event.target.selectionStart : edited.caret);
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            aria-invalid={note?.error != null}
            aria-describedby={note !== null ? noteId : undefined}
            aria-controls={listOpen ? listId : undefined}
            aria-activedescendant={listOpen && shown.length > 0 ? `${listId}-${activeIndex}` : undefined}
            // Founder's decision (#108): opening a Room puts the cursor in the composer, ready to write. #762: Metis's tab
            // gives its composer the focus itself, once the editor gave its title the focus as it opened.
            autoFocus={autoFocus}
            className="relative max-h-60 min-h-0 resize-none overflow-y-auto rounded-none border-0 bg-transparent p-0 text-base leading-normal shadow-none focus-visible:ring-0 aria-invalid:ring-0 md:text-base dark:bg-transparent"
          />
        </div>
        <div className="flex h-9 items-center justify-between gap-3">
          {/* #709: the actions on the draft, as in the prototype; each is reached by Tab and named in its tooltip. */}
          <TooltipProvider>
            <fieldset aria-label="Message actions" className="m-0 flex min-w-0 items-center gap-1 border-0 p-0">
              {onAttach && (
                // #709: the file input is the clip itself, inside its label: a click or Enter opens the browser's
                // chooser with no script. Its key is the number of files, so after a choice or a removal it is a new
                // input, and the same file can be chosen again.
                <Tooltip>
                  <TooltipTrigger asChild>
                    <label className="relative inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-all focus-within:ring-3 focus-within:ring-ring/50 hover:bg-accent">
                      <input
                        key={files.length}
                        type="file"
                        multiple
                        accept={ATTACHMENT_ACCEPT}
                        aria-label="Attach files"
                        className="sr-only"
                        // `files` is null only on an input that is not of type file.
                        onChange={(event) =>
                          attach(onAttach, Array.from(event.target.files ?? new DataTransfer().files))
                        }
                      />
                      <Paperclip aria-hidden className="size-5" />
                    </label>
                  </TooltipTrigger>
                  <TooltipContent side="top">Attach files</TooltipContent>
                </Tooltip>
              )}
              {mentionable && (
                <ComposerAction label="Mention someone" size="icon" onClick={openMention}>
                  <AtSign className="size-5" />
                </ComposerAction>
              )}
              {/* Only where the browser recognizes speech (#709); elsewhere the button is not there. */}
              {dictation.start !== null && (
                <ComposerAction
                  label={dictation.listening ? "Stop dictation" : "Dictate message"}
                  aria-pressed={dictation.listening}
                  onClick={() => dictation.start && dictate(dictation.start)}
                >
                  <Mic className="size-5 in-aria-pressed:animate-pulse" />
                </ComposerAction>
              )}
              {onRewrite && (
                <RewriteAction
                  disabled={draft.text.trim() === "" || rewrite.current?.state === "asking"}
                  onChoose={(style) => void rewrite.ask(onRewrite, draft.text, style)}
                />
              )}
            </fieldset>
          </TooltipProvider>
          <Button
            type="submit"
            size="icon"
            className="size-9 rounded-md"
            aria-label="Send message"
            disabled={!hasSomethingToSend(draft.text, files)}
          >
            <ArrowUp className="size-5" />
          </Button>
        </div>
      </form>
      {!compact && (
        // #434, #1297: who is writing, under the box, in the Room's bottom margin: out of the flow, it moves neither the
        // conversation nor the composer, and paints over no message.
        <div className="absolute inset-x-0 top-full h-5 bg-background">
          <TypingLine names={typingNames} className="py-0" />
        </div>
      )}
    </div>
  );
}
