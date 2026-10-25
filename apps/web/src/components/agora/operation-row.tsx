import { Info } from "lucide-react";
import { cn } from "@/lib/utils.ts";
import { Badge } from "./badge.tsx";

type Access = "read" | "write";

type Props = {
  name: string;
  description: string | null;
  /** pen.dev: Access=Read|Needs approval (`write`). */
  access: Access;
  /** The server's word that it only reads: a suggestion beside the choice, never the choice (P7). */
  readOnlyHint: boolean;
  /** Came with the last "Update list". */
  isNew?: boolean;
  onChange: (access: Access) => void;
  disabled?: boolean;
};

const CHOICES: Array<{ access: Access; label: string }> = [
  { access: "read", label: "Read" },
  { access: "write", label: "Needs approval" },
];

/**
 * pen.dev: Library / Operation row (Access=Needs approval|Read), design/379-tools. One operation the server offers, with
 * the choice between Read and Needs approval drawn as Controls / Tab: one of two, so radios to assistive technology.
 */
export function OperationRow({ name, description, access, readOnlyHint, isNew = false, onChange, disabled }: Props) {
  return (
    <li aria-label={name} className="flex items-center gap-4 rounded-md px-4 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm leading-normal font-medium">{name}</span>
          {isNew && <Badge variant="accent">New</Badge>}
          {readOnlyHint && (
            <Badge variant="outline" icon={Info}>
              Server: read-only
            </Badge>
          )}
        </div>
        {description !== null && <p className="text-13 leading-5 text-muted-foreground">{description}</p>}
      </div>
      <div role="radiogroup" aria-label={`Access of ${name}`} className="flex shrink-0 gap-1 rounded-lg bg-muted p-1">
        {CHOICES.map((choice) => (
          <label
            key={choice.access}
            className={cn(
              "flex h-8 cursor-pointer items-center rounded-md px-3 text-13 leading-5 font-medium has-disabled:cursor-default has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
              access === choice.access
                ? "border border-border bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <input
              type="radio"
              name={`access-${name}`}
              checked={access === choice.access}
              onChange={() => onChange(choice.access)}
              disabled={disabled}
              className="sr-only"
            />
            {choice.label}
          </label>
        ))}
      </div>
    </li>
  );
}
