import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { applyAppStyles } from "@/testing/styles.ts";
import { RowMenu } from "./row-menu.tsx";

// fails if (#900): a People row's menu loses its width, or a menu of short items cannot have its own
it.each([
  [undefined, "calc(var(--spacing) * 70)"],
  ["w-40", "calc(var(--spacing) * 40)"],
])("with the class %s, the menu is %s wide", (contentClassName, width) => {
  applyAppStyles();
  render(
    <RowMenu
      label="Ana"
      open
      onOpenChange={vi.fn()}
      busy={false}
      {...(contentClassName !== undefined && { contentClassName })}
    >
      <DropdownMenuItem>Rename</DropdownMenuItem>
    </RowMenu>,
  );
  expect(getComputedStyle(screen.getByRole("menu")).width).toBe(width);
});
