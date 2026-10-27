import { Dialog as DialogPrimitive } from "radix-ui";
import { type ComponentProps, useState } from "react";

/**
 * What opened the dialog: the focused element, or the button of the menu whose item opened it, since the menu and its
 * item go away as the dialog opens (the "Actions for…" of a row). Radix labels a menu by the button that opens it.
 */
function openerOf(focused: Element | null): HTMLElement | null {
  const menu = focused?.closest('[role="menu"][aria-labelledby]');
  const opener = menu ? document.getElementById(menu.getAttribute("aria-labelledby") ?? "") : focused;
  return opener instanceof HTMLElement ? opener : null;
}

/**
 * The page's title, for when what opened the dialog is gone or disabled: the row the dialog removed, with its menu. It
 * takes the focus without joining the Tab order.
 */
function focusTitle() {
  const title = document.querySelector("h1");
  if (!(title instanceof HTMLElement)) return;
  if (!title.hasAttribute("tabindex")) title.tabIndex = -1;
  title.focus({ preventScroll: true });
}

/**
 * The content of a Dialog or a Sheet that gives the focus back to what opened it, as docs/DESIGN.md asks ("Ao fechar,
 * o foco volta para o que abriu o diálogo", #451). Radix gives it back only to a DialogTrigger, and every dialog here
 * opens by state, so Radix left the focus on the body.
 */
export function ReturningContent({ onCloseAutoFocus, ...props }: ComponentProps<typeof DialogPrimitive.Content>) {
  // Read while rendering the opening, before the commit: a menu item that opened it is still in the page then.
  const [opener] = useState(() => openerOf(document.activeElement));
  return (
    <DialogPrimitive.Content
      {...props}
      onCloseAutoFocus={(event) => {
        onCloseAutoFocus?.(event);
        if (event.defaultPrevented) return;
        event.preventDefault();
        // Something already took the focus as the dialog closed, like the composer of the Room it created (#108).
        if (document.activeElement !== null && document.activeElement !== document.body) return;
        opener?.focus();
        if (document.activeElement !== opener) focusTitle();
      }}
    />
  );
}
