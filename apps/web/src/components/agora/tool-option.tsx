import { Check } from "lucide-react";
import { cn } from "@/lib/utils.ts";
import { type Provider, ProviderMark } from "./provider-mark.tsx";

type Props = {
  provider: Provider;
  name: string;
  /** "Audience: Product docs", or "Audience: Workspace". */
  meta: string;
  checked: boolean;
  onToggle: () => void;
  disabled?: boolean;
};

/**
 * pen.dev: Library / Tool option (State=Checked|Unchecked), design/379-tools. A Tool of the workspace in the agent's
 * editor; picking it gives the agent nothing by itself, since each Room allows only the Tools of its audience (P8).
 */
export function ToolOption({ provider, name, meta, checked, onToggle, disabled = false }: Props) {
  return (
    <li>
      <label className="flex h-14 cursor-pointer items-center gap-3 rounded-md px-3 hover:bg-muted/50 has-disabled:cursor-default">
        <input type="checkbox" checked={checked} onChange={onToggle} disabled={disabled} className="peer sr-only" />
        <span
          aria-hidden
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded-sm peer-focus-visible:ring-3 peer-focus-visible:ring-ring/50",
            checked ? "bg-primary text-primary-foreground" : "border border-input bg-background",
          )}
        >
          {checked && <Check className="size-3" />}
        </span>
        <ProviderMark provider={provider} size="small" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm leading-normal font-medium">{name}</span>
          <span className="truncate text-xs leading-normal text-muted-foreground">{meta}</span>
        </span>
      </label>
    </li>
  );
}
