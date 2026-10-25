import { cn } from "@/lib/utils.ts";
import { type Provider, ProviderMark } from "./provider-mark.tsx";

type Props = {
  provider: Provider;
  name: string;
  /** Linear's address, or what any other server takes. */
  detail: string;
  selected: boolean;
  onSelect: () => void;
  disabled?: boolean;
};

/**
 * pen.dev: Library / Server option (State=Selected|Default), design/379-tools. The server of a new Tool, a radio card:
 * Linear ready with its address, or any other remote MCP server.
 */
export function ServerOption({ provider, name, detail, selected, onSelect, disabled = false }: Props) {
  return (
    <label
      className={cn(
        "flex h-14 cursor-pointer items-center gap-3 rounded-lg px-3 has-disabled:cursor-default has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
        selected ? "border-2 border-ring bg-accent" : "border border-border bg-background",
      )}
    >
      <input
        type="radio"
        name="tool-server"
        checked={selected}
        onChange={onSelect}
        disabled={disabled}
        className="peer sr-only"
      />
      <span
        aria-hidden
        className={cn(
          "flex size-4 shrink-0 items-center justify-center rounded-full border bg-background",
          selected ? "border-primary" : "border-input",
        )}
      >
        {selected && <span className="size-2 rounded-full bg-primary" />}
      </span>
      <ProviderMark provider={provider} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm leading-normal font-medium">{name}</span>
        <span className="truncate text-xs leading-normal text-muted-foreground">{detail}</span>
      </span>
    </label>
  );
}
