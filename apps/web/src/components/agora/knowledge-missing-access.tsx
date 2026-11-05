import type { RoomAgentKnowledgeResponse } from "@agora/contracts";

type Missing = RoomAgentKnowledgeResponse["agents"][number]["missingAccess"];

/** ADR-0082: names come only from the reader's redacted response, never from the old suspension event. */
export function KnowledgeMissingAccess({ missing }: { missing: Missing }) {
  return (
    <ul className="flex flex-col gap-1 text-13 leading-5 text-muted-foreground">
      {missing.map((person) => {
        const readable = person.collections.map((collection) => collection.name).join(", ");
        const hidden = person.hiddenCollectionCount;
        const unnamed = hidden > 0 ? `${hidden} ${hidden === 1 ? "Collection" : "Collections"} you can't view` : "";
        const collections = [readable, unnamed].filter(Boolean).join(" and ");
        return <li key={person.userId} className="wrap-anywhere">{`${person.name} can't read ${collections}.`}</li>;
      })}
    </ul>
  );
}
