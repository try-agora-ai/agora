import { CheckIcon, ChevronDown } from "lucide-react";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuSeparator,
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
  separateFirst = false,
  disabled = false,
}: {
  label: string;
  value: string;
  options: Array<{ value: string; name: string }>;
  onChange: (value: string) => void;
  /**
   * The trigger's and the menu's width, as the screen draws it: 200 px in All rooms; in Runs 152, and 168 by decision;
   * a Tool's audience 240 on its page and the whole field in Add tool (design/379-tools).
   */
  width?: "w-50" | "w-38" | "w-42" | "w-60" | "w-full";
  /** A line under the first option: Workspace above the Collections (design/379-tools, Audience open). */
  separateFirst?: boolean;
  disabled?: boolean;
}) {
  const chosen = options.find((option) => option.value === value)?.name ?? "";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          disabled={disabled}
          aria-label={`${label}: ${chosen}`}
          className={cn(
            "h-9 justify-between px-3 font-normal data-[state=open]:border-ring data-[state=open]:ring-1 data-[state=open]:ring-ring",
            // The whole field of a form is Controls / Select at 40 px, as Add tool draws it.
            width === "w-full" && "h-10",
            width,
          )}
        >
          <span className="truncate">{chosen}</span>
          <ChevronDown aria-hidden className="text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className={width === "w-full" ? "w-(--radix-dropdown-menu-trigger-width)" : width}
      >
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {options.map((option, index) => (
            // Overlay / Menu item draws the mark left of the name; the shadcn item puts it on the right.
            <div key={option.value} className="contents">
              <DropdownMenuPrimitive.RadioItem
                value={option.value}
                className="relative flex min-h-8.75 cursor-default items-center rounded-md py-1.5 pr-2 pl-8 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground"
              >
                <span className="pointer-events-none absolute left-2.5 flex items-center">
                  <DropdownMenuPrimitive.ItemIndicator>
                    <CheckIcon aria-hidden className="size-4" />
                  </DropdownMenuPrimitive.ItemIndicator>
                </span>
                <span className="min-w-0 flex-1 wrap-anywhere">{option.name}</span>
              </DropdownMenuPrimitive.RadioItem>
              {separateFirst && index === 0 && options.length > 1 && <DropdownMenuSeparator />}
            </div>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
