/** One field that changed: its label and what changed in it, already in words ("Atlas → Atlas Prime"). */
export type ConfigurationChange = { label: string; detail: string };

const shown = (value: string) => (value.trim() === "" ? "Not set" : value.trim());

/** A field typed as text; a long one says only that it changed, the editor shows it whole. */
export function textChange(label: string, before: string, after: string, long = false): ConfigurationChange[] {
  if (before.trim() === after.trim()) return [];
  return [{ label, detail: long ? "Updated" : `${shown(before)} → ${shown(after)}` }];
}

/** A set picked from a list: the names added and removed, by the ids in it before and after. */
export function selectionChange(
  label: string,
  before: string[],
  after: string[],
  nameOf: (id: string) => string,
): ConfigurationChange[] {
  const added = after.filter((id) => !before.includes(id)).map(nameOf);
  const removed = before.filter((id) => !after.includes(id)).map(nameOf);
  const parts = [
    added.length > 0 && `Added: ${added.join(", ")}`,
    removed.length > 0 && `Removed: ${removed.join(", ")}`,
  ];
  return added.length + removed.length === 0 ? [] : [{ label, detail: parts.filter(Boolean).join(" · ") }];
}

/** Prototype: Agents / ConfigurationChanges (agent-builder.tsx), "What changed" of Review changes: only the fields that changed. */
export function ConfigurationChanges({ changes }: { changes: ConfigurationChange[] }) {
  return (
    <section aria-labelledby="what-changed-label" className="flex flex-col gap-2">
      <h3 id="what-changed-label" className="text-13 leading-5 font-medium">
        What changed
      </h3>
      <ul aria-labelledby="what-changed-label" className="flex flex-col rounded-lg border border-border">
        {changes.map((change) => (
          <li key={change.label} className="flex gap-3 border-b border-border px-3 py-2 last:border-b-0">
            <span className="w-24 shrink-0 text-13 leading-5 font-medium">{change.label}</span>
            <span className="min-w-0 text-13 leading-5 break-words text-muted-foreground">{change.detail}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
