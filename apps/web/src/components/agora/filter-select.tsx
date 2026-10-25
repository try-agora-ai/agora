import { CheckIcon, ChevronDown } from "lucide-react";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils.ts";

/** pen.dev: Controls / Select (State=Default|Open), a menu of options with the chosen one checked. */
export function FilterSelect({
  label,
  value,
  options,
  onChange,
  width = "w-50",
}: {
  label: string;
  value: string;
  options: Array<{ value: string; name: string }>;
  onChange: (value: string) => void;
  /** The trigger's and the menu's width, as the screen draws it: 200 px in All rooms; in Runs 152, and 168 by decision. */
  width?: "w-50" | "w-38" | "w-42";
}) {
  const chosen = options.find((option) => option.value === value)?.name ?? "";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          aria-label={`${label}: ${chosen}`}
          className={cn(
            "h-9 justify-between px-3 font-normal data-[state=open]:border-ring data-[state=open]:ring-1 data-[state=open]:ring-ring",
            width,
          )}
        >
          <span className="truncate">{chosen}</span>
          <ChevronDown aria-hidden className="text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className={width}>
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {options.map((option) => (
            // Overlay / Menu item draws the mark left of the name; the shadcn item puts it on the right.
            <DropdownMenuPrimitive.RadioItem
              key={option.value}
              value={option.value}
              className="relative flex h-8.75 cursor-default items-center rounded-md pr-2 pl-8 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground"
            >
              <span className="pointer-events-none absolute left-2.5 flex items-center">
                <DropdownMenuPrimitive.ItemIndicator>
                  <CheckIcon aria-hidden className="size-4" />
                </DropdownMenuPrimitive.ItemIndicator>
              </span>
              {option.name}
            </DropdownMenuPrimitive.RadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
