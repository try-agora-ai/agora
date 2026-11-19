import { act, fireEvent, render, screen } from "@testing-library/react";
import { Mail } from "lucide-react";
import { expect, it } from "vitest";
import { portraitImages } from "@/testing/portrait-images.ts";
import { applyAppStyles } from "@/testing/styles.ts";
import { Avatar } from "./avatar.tsx";

const avatar = () => document.querySelector("[data-slot=avatar]");

// fails if: a saved agent keeps initials instead of its decorative portrait or loses its 2x image
it("a saved agent shows its stable portrait with an empty alt and a 2x source", async () => {
  portraitImages();
  render(<Avatar kind="agent" name="Atlas" {...{ agentId: "agent_atlas" }} />);

  const portrait = await screen.findByRole("presentation");
  expect(portrait).toHaveAttribute("src", "/agent-portraits/10.webp");
  expect(portrait).toHaveAttribute("srcset", "/agent-portraits/10.webp 1x, /agent-portraits/10@2x.webp 2x");
  expect(portrait).toHaveAttribute("alt", "");
  expect(screen.queryByText("AT")).toBeNull();
});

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

// fails if: renaming changes a face or switching ids leaves the previous portrait mounted
it("renaming keeps the portrait while a different identity selects a new one", async () => {
  portraitImages();
  const { rerender } = render(<Avatar kind="agent" name="Atlas" agentId="agent_atlas" />);
  expect(await screen.findByRole("presentation")).toHaveAttribute("src", "/agent-portraits/10.webp");
  rerender(<Avatar kind="agent" name="Renamed" agentId="agent_atlas" />);
  expect(screen.getByRole("presentation")).toHaveAttribute("src", "/agent-portraits/10.webp");
  rerender(<Avatar kind="agent" name="Atlas" agentId="agent_iris" />);
  expect(await screen.findByRole("presentation")).toHaveAttribute("src", "/agent-portraits/06.webp");
});

// fails if: people or invitations use a portrait merely because their wrapper knows an id
it.each(["person", "invite"] as const)("%s never uses an agent portrait", (kind) => {
  const images = portraitImages();
  render(
    kind === "person" ? (
      <Avatar kind="person" name="Ada" agentId="agent_atlas" />
    ) : (
      <Avatar kind="invite" agentId="agent_atlas" />
    ),
  );
  expect(images).toHaveLength(0);
  expect(screen.queryByRole("presentation")).toBeNull();
});

// fails if: a failed request leaves a blank face instead of initials, or drops the caller's dimensions
it("a failed portrait falls back to initials inside the same size", async () => {
  applyAppStyles();
  const images = portraitImages();
  const { rerender } = render(<Avatar kind="agent" name="Atlas" agentId="agent_atlas" className="size-24" />);
  await screen.findByRole("presentation");
  rerender(<Avatar kind="agent" name="Atlas" agentId="agent_iris" className="size-24" />);
  await screen.findByRole("presentation");
  await act(async () => images.at(-1)?.dispatchEvent(new Event("error")));
  expect(screen.getByText("AT")).toBeInTheDocument();
  expect(screen.queryByRole("presentation")).toBeNull();
  const face = avatar();
  if (!face) throw new Error("No avatar");
  expect(getComputedStyle(face).width).toBe("calc(var(--spacing) * 24)");
  expect(getComputedStyle(face).height).toBe("calc(var(--spacing) * 24)");
});

// fails if: src loads but the browser cannot load the selected 2x resource and leaves a broken image
it("a failed displayed 2x image falls back to initials", async () => {
  portraitImages();
  render(<Avatar kind="agent" name="Atlas" agentId="agent_atlas" />);
  fireEvent.error(await screen.findByRole("presentation"));
  expect(screen.getByText("AT")).toBeInTheDocument();
  expect(screen.queryByRole("presentation")).toBeNull();
});

const BEA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";

// fails if: a person with a photo keeps their initials, or the photo is not the Ágora's copy at its version (ADR-0137)
it("a person with a photo shows the Ágora's copy of it, decorative, instead of the initials", async () => {
  portraitImages();
  render(<Avatar kind="person" name="Bea Souza" photo={{ userId: BEA, version: "1767225600000" }} />);

  const photo = await screen.findByRole("presentation");
  expect(photo).toHaveAttribute("src", `/api/people/${BEA}/photo?v=1767225600000`);
  expect(photo).toHaveAttribute("alt", "");
  expect(screen.queryByText("BS")).toBeNull();
});

// fails if: a person without a photo asks for one, or loses their initials
it("a person without a photo keeps the initials and asks for no image", () => {
  const images = portraitImages();
  render(<Avatar kind="person" name="Bea Souza" photo={{ userId: BEA, version: null }} />);

  expect(screen.getByText("BS")).toBeInTheDocument();
  expect(images).toHaveLength(0);
});

// fails if: a photo that fails to load leaves a blank face instead of the initials
it("a photo that fails to load falls back to the initials", async () => {
  portraitImages();
  render(<Avatar kind="person" name="Bea Souza" photo={{ userId: BEA, version: "1767225600000" }} />);

  fireEvent.error(await screen.findByRole("presentation"));

  expect(screen.getByText("BS")).toBeInTheDocument();
  expect(screen.queryByRole("presentation")).toBeNull();
});
