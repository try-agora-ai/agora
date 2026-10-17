import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { Avatar } from "./avatar.tsx";

const avatar = () => document.querySelector("[data-slot=avatar]");

// fails if: a Kind of the library is drawn with another one's face, or loses the token that sets it apart
it.each([
  ["person", "AL", "bg-secondary"],
  ["agent", "AT", "bg-agent-tint"],
] as const)("Kind=%s shows the initials on its own fill", (kind, initials, fill) => {
  render(<Avatar kind={kind} name={kind === "agent" ? "Atlas" : "Ada Lovelace"} />);

  expect(avatar()).toHaveAttribute("data-kind", kind);
  expect(screen.getByText(initials)).toHaveClass(fill);
});

// fails if: the agent's initials are not in the primary color of the library, or the person's leave the foreground
it.each([
  ["person", "text-foreground"],
  ["agent", "text-primary"],
] as const)("Kind=%s draws its initials in its own color", (kind, color) => {
  render(<Avatar kind={kind} name="Atlas" />);

  expect(avatar()).toHaveClass(color);
});

// fails if: an invite shows initials instead of the mail glyph, or loses its muted fill or its border
it("Kind=Invite shows the mail glyph on the muted fill with a border, and no initials", () => {
  render(<Avatar kind="invite" />);

  expect(avatar()).toHaveAttribute("data-kind", "invite");
  expect(avatar()?.querySelector("[data-slot=avatar-fallback]")).toHaveClass("bg-muted", "border", "border-border");
  expect(avatar()?.querySelector("svg.lucide-mail")).not.toBeNull();
  expect(avatar()?.textContent).toBe("");
});

// fails if: the face beside a name is read aloud, repeating the name as letters
it("the avatar beside a name is decorative: the initials are hidden from assistive technology", () => {
  render(<Avatar kind="person" name="Ada Lovelace" />);

  expect(screen.getByText("AL")).toHaveAttribute("aria-hidden", "true");
});

// fails if: Presence=Online has no dot, or the dot has no accessible name
it("Presence=Online puts a dot named Online on the face; Presence=None has none", () => {
  const { unmount } = render(<Avatar kind="person" name="Ada Lovelace" presence="online" />);
  expect(screen.getByRole("img", { name: "Online" })).toBeInTheDocument();
  unmount();

  render(<Avatar kind="person" name="Ada Lovelace" />);
  expect(screen.queryByRole("img", { name: "Online" })).toBeNull();
});
