import { Layers } from "lucide-react";
import { useEffect, useState } from "react";
import type { LinkableCollection, LinkedCollection, LinkFailure } from "@/hooks/use-room-collections.ts";
import { connectionKindsText, itemCountText } from "@/lib/collections.ts";
import { CollectionOption } from "./collection-option.tsx";
import { FormDialog } from "./form-dialog.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";

type Props = {
  open: boolean;
  onClose: () => void;
  roomName: string;
  /** What the Room already uses: listed checked and dimmed, "In this Room". */
  linked: LinkedCollection[];
  /** What the admin may link, or the message to show when it could not be read. */
  loadLinkable: (signal: AbortSignal) => Promise<LinkableCollection[] | string>;
  /** Links one Collection with the `eventId` of its attempt; resolves with why it was not linked, or `null`. */
  onAdd: (collectionId: string, eventId: string) => Promise<LinkFailure | null>;
  /** #301: members of the Room lack access to the Collection; the dialog closes and this one names them. */
  onRefused: (refusal: { name: string; userIds: string[] }) => void;
};

/** pen.dev: Room / Collection option, Meta: "From Notion, Google Drive and Files · 5 items" (#285). */
function metaOf(option: Pick<LinkableCollection, "connectionKinds" | "itemCount">): string {
  const origin = option.connectionKinds.length > 0 ? `From ${connectionKindsText(option.connectionKinds)}` : "";
  const count = option.itemCount === null ? "" : itemCountText(option.itemCount);
  return [origin, count].filter(Boolean).join(" · ");
}

const labelOf = (count: number) => {
  if (count === 0) return "Add Collections";
  return count === 1 ? "Add 1 Collection" : `Add ${count} Collections`;
};

/**
 * pen.dev: Add and Add · No access of `collections.pen` (design/242-room-collections), on Overlay / Dialog (Kind=Form,
 * Size=Medium): the Collections the admin of the Room has access to, a Room / Collection option each, the ones the
 * Room uses already checked. The text says the rule of #3 (#309, design/299-room-access): everyone in the Room needs
 * access to what is added. With nothing to offer, it says why and only Close is left. A refusal because members lack
 * access closes it, for the dialog that names them.
 */
export function AddCollectionsDialog({ open, onClose, roomName, linked, loadLinkable, onAdd, onRefused }: Props) {
  const [linkable, setLinkable] = useState<LinkableCollection[] | null>(null);
  // ADR-0030: each chosen Collection carries the `eventId` of its attempt to link it, sent again while it is tried again.
  // Both leave together, when it is linked (by the answer or through the live stream) or unchecked, so choosing it
  // again, even after removing it from the Room, is a new attempt with a new `eventId`.
  const [chosen, setChosen] = useState<{ id: string; eventId: string }[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let current = true;
    setLinkable(null);
    void loadLinkable(controller.signal).then((loaded) => {
      if (!current) return;
      if (typeof loaded === "string") setSubmitError(loaded);
      else setLinkable(loaded);
    });
    return () => {
      controller.abort();
      current = false;
    };
  }, [open, loadLinkable]);

  function close() {
    setChosen([]);
    setSubmitError(null);
    onClose();
  }

  const toggle = (id: string) =>
    setChosen((current) =>
      current.some((each) => each.id === id)
        ? current.filter((each) => each.id !== id)
        : [...current, { id, eventId: crypto.randomUUID() }],
    );

  // `linkable` is read once, when the dialog opens; a Collection linked since (one of a batch that failed further on,
  // or one another admin added) comes back in `linked`, counts only there and leaves the selection, so the button
  // counts and sends only what is left to add.
  // Set while rendering, not in an effect, so no frame shows the old count (react.dev: adjusting state on a prop change).
  const inRoom = new Set(linked.map((collection) => collection.id));
  if (chosen.some(({ id }) => inRoom.has(id))) setChosen(chosen.filter(({ id }) => !inRoom.has(id)));

  async function submit() {
    setSubmitting(true);
    setSubmitError(null);
    // One at a time, in the order chosen: whichever was linked leaves the selection, so trying again sends the rest.
    for (const { id, eventId } of chosen) {
      const failure = await onAdd(id, eventId);
      if (failure !== null) {
        setSubmitting(false);
        if (typeof failure === "string") {
          setSubmitError(failure);
          return;
        }
        // Nothing to try again until they get access or leave the Room (design decision 4): only the refusal is left.
        const name = (linkable ?? []).find((collection) => collection.id === id)?.name ?? "the Collection";
        close();
        onRefused({ name, userIds: failure.withoutAccess });
        return;
      }
      setChosen((current) => current.filter((each) => each.id !== id));
    }
    setSubmitting(false);
    close();
  }

  const noAccess = linkable !== null && linkable.length === 0 && linked.length === 0;
  const options = [
    ...(linkable ?? [])
      .filter((collection) => !inRoom.has(collection.id))
      .map((collection) => ({ ...collection, linked: false })),
    // The Room's list says where a linked Collection comes from, not how many items it has.
    ...linked.map((collection) => ({
      id: collection.id,
      name: collection.name,
      connectionKinds: collection.connectionKinds,
      itemCount: null,
      linked: true,
    })),
  ].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <FormDialog
      open={open}
      onClose={close}
      title={`Add Collections to ${roomName}`}
      description={
        noAccess
          ? "You can add the Collections an Owner gave you access to."
          : `Agents in ${roomName} will search what you add. Everyone in the Room needs access to it.`
      }
      submitLabel={labelOf(chosen.length)}
      submittingText="Adding…"
      onSubmit={submit}
      submitting={submitting}
      submitDisabled={chosen.length === 0}
      dirty={chosen.length > 0}
      submitError={submitError}
      size="medium"
      closeOnly={noAccess}
    >
      {noAccess ? (
        <div className="py-6">
          <WorkEmptyState
            icon={Layers}
            title="You don't have access to any Collection"
            description="Ask an Owner to give you access in Library → Collections."
          />
        </div>
      ) : (
        <div className="flex max-h-[min(372px,45vh)] flex-col overflow-y-auto">
          {linkable !== null &&
            options.map((option) => (
              <CollectionOption
                key={option.id}
                name={option.name}
                meta={metaOf(option)}
                state={option.linked ? "linked" : chosen.some(({ id }) => id === option.id) ? "checked" : "unchecked"}
                onToggle={() => toggle(option.id)}
                disabled={submitting}
              />
            ))}
        </div>
      )}
    </FormDialog>
  );
}
