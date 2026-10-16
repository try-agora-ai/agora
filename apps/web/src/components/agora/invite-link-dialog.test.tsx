import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { InviteLinkDialog } from "./invite-link-dialog.tsx";

const LINK = "http://web.test/invite#token=abc";

function renderDialog() {
  render(<InviteLinkDialog open onClose={() => undefined} links={[{ email: "helena@acme.com", link: LINK }]} />);
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// fails if: Copy does not put the link on the clipboard, or does not say it did
it("Copy puts the link on the clipboard and says Copied", async () => {
  const copied: string[] = [];
  vi.stubGlobal("navigator", { clipboard: { writeText: async (text: string) => void copied.push(text) } });
  renderDialog();

  expect(await screen.findByRole("button", { name: "Copied" })).toBeVisible();
  expect(copied).toEqual([LINK]);
});

// fails if: a browser without the clipboard (or one that refuses it) is told the link was copied
it("without the clipboard, Copy says to copy the link by hand and selects it, instead of Copied", async () => {
  vi.stubGlobal("navigator", {
    clipboard: {
      writeText: async () => {
        throw new DOMException("Write permission denied.", "NotAllowedError");
      },
    },
  });
  renderDialog();

  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't copy. The link is selected: copy it by hand.");
  expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
  const field = screen.getByRole("textbox", { name: "Invite link for helena@acme.com" });
  expect(document.activeElement).toBe(field);
});

// fails if: a browser with no clipboard at all is told the link was copied
it("in a browser with no clipboard at all, Copy does not say Copied", async () => {
  vi.stubGlobal("navigator", {});
  renderDialog();

  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't copy. The link is selected: copy it by hand.");
  expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
});
