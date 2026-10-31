import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { ArchivedBar, keptWith } from "./archived-bar.tsx";

// #441: the band of an archived Room, in place of its composer.

const band = () => screen.getByRole("region", { name: "Archived" });

// fails if: the band does not say the Room is read-only, or offers the restore to who may not restore it
it("says the Room is read-only and nothing was deleted, without Restore Room for who may not restore it", () => {
  render(<ArchivedBar canRestore={false} restoring={false} error={null} onRestore={() => undefined} kept={null} />);

  expect(band()).toHaveTextContent("Archived·This Room is read-only. Nothing in it was deleted.");
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
});

// fails if: an admin's "Restore Room" does not restore
it("offers Restore Room to an admin, and restores on a click", () => {
  let restored = 0;
  render(<ArchivedBar canRestore restoring={false} error={null} onRestore={() => restored++} kept={null} />);

  fireEvent.click(screen.getByRole("button", { name: "Restore Room" }));

  expect(restored).toBe(1);
  expect(screen.getByRole("button", { name: "Restore Room" })).toBeEnabled();
});

// fails if: the restore on its way can be sent again, or does not say so
it("while the restore is on its way, the button says so and waits", () => {
  render(<ArchivedBar canRestore restoring error={null} onRestore={() => undefined} kept={null} />);

  expect(screen.getByRole("button", { name: "Restoring…" })).toBeDisabled();
  expect(band()).toHaveTextContent("This Room is read-only.");
});

// fails if: a failed restore does not say why, or stops offering to try again
it("a failed restore says why in place of the read-only line, and Restore Room stays", () => {
  render(
    <ArchivedBar canRestore restoring={false} error="Could not reach Agora." onRestore={() => undefined} kept={null} />,
  );

  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent("Could not reach Agora.");
  expect(band()).not.toHaveTextContent("This Room is read-only.");
  expect(screen.getByRole("button", { name: "Restore Room" })).toBeEnabled();
});

// fails if: what the person was writing is not there to copy, or can be edited as if it could still be sent
it("keeps what the person was writing, read-only, to copy", () => {
  render(<ArchivedBar canRestore={false} restoring={false} error={null} onRestore={() => undefined} kept="ship it" />);

  expect(screen.getByRole("alert")).toHaveTextContent(
    "Your message wasn't sent because the Room was archived. Copy it to keep it.",
  );
  expect(screen.getByRole("textbox", { name: "Your unsent message" })).toHaveValue("ship it");
  expect(screen.getByRole("textbox", { name: "Your unsent message" })).toHaveAttribute("readonly");
});

// fails if: a second text left unsent replaces the first, or they run together
it("keeps each text left unsent, apart and in order", () => {
  expect(keptWith(null, "ship it")).toBe("ship it");
  expect(keptWith("ship it", "half a thought")).toBe("ship it\n\nhalf a thought");
});
