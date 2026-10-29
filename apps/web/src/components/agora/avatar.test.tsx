import { render, screen } from "@testing-library/react";
import { Mail } from "lucide-react";
import { expect, it } from "vitest";
import { Avatar } from "./avatar.tsx";

const avatar = () => document.querySelector("[data-slot=avatar]");

// fails if: a person or agent gets the wrong kind or loses their initials
it.each([
  ["person", "Ada Lovelace", "AL"],
  ["agent", "Atlas", "AT"],
] as const)("Kind=%s identifies the face and shows the initials", (kind, name, initials) => {
  render(<Avatar kind={kind} name={name} />);

  expect(avatar()).toHaveAttribute("data-kind", kind);
  expect(screen.getByText(initials)).toBeInTheDocument();
});

// fails if: an invite replaces the envelope with an unrelated glyph or shows initials
it("Kind=Invite shows the invitation glyph without initials", () => {
  render(<Avatar kind="invite" />);

  expect(avatar()).toHaveAttribute("data-kind", "invite");
  const face = avatar()?.querySelector("[data-slot=avatar-fallback]");
  expect(face).toHaveAttribute("aria-hidden", "true");
  const icon = face?.querySelector("svg");
  const { container: reference } = render(<Mail />);
  expect(icon).toBeInTheDocument();
  expect(icon?.innerHTML).toBe(reference.querySelector("svg")?.innerHTML);
  expect(face?.textContent).toBe("");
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
