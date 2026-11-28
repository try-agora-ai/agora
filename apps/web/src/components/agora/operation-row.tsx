import { CircleAlert, CircleHelp, Info } from "lucide-react";
import { cn } from "@/lib/utils.ts";
import { Badge } from "./badge.tsx";

type Access = "read" | "write" | "off";

type Props = {
  name: string;
  description: string | null;
  /** pen.dev: Access=Read|Needs approval (`write`); ADR-0119: Off, never offered to an agent. */
  access: Access;
  /** Launch pack: its description or the server's hint leaves what it does unclear; listed first, to check. */
  unclear?: boolean;
  /** The server's word that it only reads: a suggestion beside the choice, never the choice (P7). */
  readOnlyHint: boolean;
  /** Came with the last "Update list". */
  isNew?: boolean;
  /** #1402: why no agent is offered it, its input schema being one the run cannot offer. */
  problem?: string | null;
  onChange: (access: Access) => void;
  disabled?: boolean;
};

const CHOICES: Array<{ access: Access; label: string }> = [
  { access: "read", label: "Read" },
  { access: "write", label: "Needs approval" },
  { access: "off", label: "Off" },
];

/**
 * Launch pack: an operation whose effect is unclear, to check first: the server gave no description, or says it only
 * reads while it still needs approval.
 */
export function isUnclear(operation: { description: string | null; access: Access; readOnlyHint: boolean }): boolean {
  return (operation.description ?? "").trim() === "" || (operation.readOnlyHint && operation.access === "write");
}

/**
 * pen.dev: Library / Operation row (Access=Needs approval|Read), design/379-tools. One operation the server offers, with
 * the choice between Read, Needs approval and Off (ADR-0119) drawn as Controls / Tab: one of three, so radios to
 * assistive technology.
 */
export function OperationRow({
  name,
  description,
  access,
  readOnlyHint,
  isNew = false,
  unclear = false,
  problem = null,
  onChange,
  disabled,
}: Props) {
  return (
    <li aria-label={name} data-access={access} className="flex items-center gap-4 rounded-md px-3 py-2">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm leading-normal font-medium">{name}</span>
          {isNew && <Badge variant="accent">New</Badge>}
          {unclear && (
            <Badge variant="outline" icon={CircleHelp}>
              Unclear
            </Badge>
          )}
          {problem !== null && (
            <Badge variant="outline" icon={CircleAlert}>
              Not offered
            </Badge>
          )}
          {readOnlyHint && (
            <Badge variant="outline" icon={Info}>
              Server: read-only
            </Badge>
          )}
        </div>
        {description !== null && <p className="text-13 leading-5 text-muted-foreground">{description}</p>}
        {problem !== null && (
          <p className="text-13 leading-5 text-destructive">
            {`Agents aren't offered it: ${problem.charAt(0).toLowerCase()}${problem.slice(1)}`}
          </p>
        )}
      </div>
      <div role="radiogroup" aria-label={`Access of ${name}`} className="flex shrink-0 gap-1 rounded-lg bg-muted p-1">
        {CHOICES.map((choice) => (
          <label
            key={choice.access}
            className={cn(
              "flex h-7 cursor-pointer items-center rounded-md px-3 text-13 leading-5 font-medium has-disabled:cursor-default has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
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
